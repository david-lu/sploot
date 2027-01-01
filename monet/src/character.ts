/**
 * The third-person character: a skinned model loaded from glTF, animated by
 * how it moves (nothing drawn until it's in).
 *
 * Standing, walking and running are blended by speed (a 1D blend space):
 * below walking pace it's mostly standing, between walking and running pace
 * it's between the two. Walk and run share one phase (0-1 through a cycle
 * of two steps), advanced by the distance covered over the stride length,
 * so the feet keep pace with the ground at any speed and the two cycles
 * never fall out of step while they blend. Each clip's stride is measured
 * from it: how fast a foot slides back while it's on the floor. The speed
 * itself eases, so a key press never snaps the pose. In the air (a jump, a
 * fall) the air pose crossfades in: with a whole jump clip, the moment of
 * it that matches how fast it's rising or falling (pushing off, tucked at
 * the top, reaching for the ground). Landing after a while in the air
 * plays the landing clip through from where its feet touch, deeper the
 * longer the fall, and shallower on the move. The whole figure tilts into what
 * it's doing: a little forward as it speeds up, hardly back as it stops (a big
 * pitch about its feet lifts them off the floor), in toward a turn.
 * And it's kept on the floor: the lowest foot is brought down (or up) to it,
 * whatever the blend made of the legs.
 */
import type { Vec3 } from 'sploot';
import { noFigure } from './humanoid';
import { blendGaits, measureStride } from './gait';
import { Hands } from './hands';
import { SneakPose, sneakClips } from './sneak';
import { JumpPose, leapContact } from './runningJump';
import { HERO_HEIGHT } from './locomotion';
import { Dynamics } from './dynamics';
import { Pose, blendPoses, mul, poseMirror, sampleClip, slotMatrices, worldMatrices, type Clip, type SkinnedModel } from './rig';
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
  sprintSpeed: number;
  /** Shared movement state when the controller drives the camera. Speeds in metres per second. */
  motion?: { vel: Vec3; yaw: number };
  crouch: number;
  stealthSprint?: boolean;
  sliding?: boolean;
  clearance: number;
  groundedTime: number;
  landingSpeed: number;
  runningLanding: boolean;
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
  readonly state = { idle: 1, walk: 0, run: 0, sprint: 0, crouch: 0, air: 0, leap: 0, land: 0, speed: 0 };
  /** Stride lengths, heights per cycle (two steps), as measured from the clips. */
  readonly stride = { walk: 1, run: 2, sprint: 3 };
  /**
   * The pace each gait was keyed at, heights a second (its stride over its
   * cycle's length), or 0 with no clip of its own: going at it, the clip
   * plays at the speed it was animated at.
   */
  readonly pace = { walk: 0, run: 0, sprint: 0 };

  private model!: SkinnedModel;
  private clips!: Record<'idle' | 'walk' | 'run' | 'sprint' | 'air' | 'land' | 'fall' | 'airIdle' | 'leapL' | 'leapR', Clip | null>;
  private index = new Map<string, number>();
  private hands!: Hands;
  private mirrorPose!: (p: Pose) => void;
  private sneak = new SneakPose();
  private jump!: JumpPose;
  private airAt = 0;
  /** A whole jump clip's moments (s): pushing off, the top, and the feet about to touch; null if it isn't one. */
  private jumpMarks: { rise: number; top: number; touch: number } | null = null;
  /** Where in the landing clip its feet touch (s), and how far its hips drop from there (figure heights). */
  private landAt = 0;
  private landDip = 0;
  /** The landing: how long since it touched down, how deep, and where the air pose was. */
  private landClock = Infinity;
  private landDepth = 0;
  /** Gait measurements and procedural clips are specific to this rig. */
  private restHeight = 1;
  private strides = new WeakMap<Clip, number | null>();
  private lowClips: ReturnType<typeof sneakClips> | null = null;
  /** The model's space to a figure 1 tall, feet at 0, centred. */
  private norm: Float32Array = new Float32Array(IDENTITY);
  private feet: { joint: number; rest: number }[] = [];
  /** The hips' joints (the thighs' tops, above the feet) and their height at rest. */
  private hips: { joints: number[]; rest: number } = { joints: [], rest: 0 };
  /** Each part's height at rest, figure heights (for how near it's sorted). */
  private partHeights: number[] = [];
  private pose!: { idle: Pose; walk: Pose; run: Pose; sprint: Pose; jump: Pose; fall: Pose; air: Pose; land: Pose; ground: Pose; key: Pose; tmp: Pose; out: Pose };
  private world = new Float32Array(0);
  private skin = new Float32Array(0);
  private phase = 0;
  private idleTime = 0;
  private facing: number | null = null;
  private fwdBefore: Vec3 | null = null;
  private speedBefore = 0;
  private tilt: Vec3 = [0, 0, 0];
  private last: Vec3 | null = null;
  private lastUp: number | null = null;
  private lastSkin: Float32Array | null = null;
  /** Fey’s hair movement (see dynamics.ts). */
  private dynamics!: Dynamics;

  constructor(model: SkinnedModel = noFigure()) {
    this.setModel(model);
  }

  /** Animate and draw this model instead (clips found by name: idle, walk, run, jump or air, land). */
  setModel(model: SkinnedModel) {
    const n = model.joints.length;
    this.pose = { idle: new Pose(n), walk: new Pose(n), run: new Pose(n), sprint: new Pose(n), jump: new Pose(n), fall: new Pose(n), air: new Pose(n), land: new Pose(n), ground: new Pose(n), key: new Pose(n), tmp: new Pose(n), out: new Pose(n) };
    this.world = new Float32Array(n * 16);
    this.lastSkin = null;

    // Fey’s hair moves on its own joint chains.
    const rest = new Pose(n).rest(model.joints);
    worldMatrices(model.joints, rest, this.world);
    this.dynamics = new Dynamics(model, this.world, false);
    model = this.model = this.dynamics.model;
    this.index = new Map(model.joints.map((j, i) => [j.name, i]));
    this.hands = new Hands(model.joints, this.index);
    this.mirrorPose = poseMirror(model.joints, this.index);
    this.skin = new Float32Array(model.slots.length * 16);

    // Its size and where its feet are, from the mesh skinned to the rest pose.
    slotMatrices(model, this.world, this.skin);
    this.dynamics.writeSlots(this.skin);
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
    // (No mesh yet: a figure 1 tall, its feet at the origin.)
    if (!(hi[1] > lo[1])) { lo.splice(0, 3, 0, 0, 0); hi.splice(0, 3, 0, 1, 0); }
    const h = hi[1] - lo[1];
    this.restHeight = h;
    this.strides = new WeakMap();
    this.lowClips = model.positions.length && this.index.has('toeL') ? sneakClips(model.joints, HERO_HEIGHT / h) : null;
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
    const thighs = feet.map((j) => model.joints[model.joints[j].parent]?.parent ?? -1).filter((j) => j >= 0);
    const hips = this.index.get('hips');
    this.hips = { joints: hips === undefined ? thighs : [hips], rest: 0 };
    this.hips.rest = this.hipsHeight();

    this.layer.setModel(model);
    // (this.skin is still the rest pose's.)
    this.partHeights = this.layer.partBones().map(({ slot, local: [x, y, z] }) => {
      const o = slot * 16, s = this.skin, nm = this.norm;
      const p = [0, 1, 2].map((c) => s[o + c] * x + s[o + 4 + c] * y + s[o + 8 + c] * z + s[o + 12 + c]);
      return nm[1] * p[0] + nm[5] * p[1] + nm[9] * p[2] + nm[13];
    });
    this.setClips(model.clips);
  }

  /** Change the moves on the current rig without rebuilding the mesh or its collision shapes. */
  setClips(clips: Clip[]) {
    const model = this.model;
    model.clips = clips;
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
    const sprint = find(/^sprint$/i);
    this.clips = {
      idle: find(/^idle$/i, /idle/i, /^stand/i),
      walk, run: run ?? walk, sprint: sprint ?? run ?? walk,
      air: find(/^air$/i, /^jump$/i, /jump/i, /fall/i),
      airIdle: find(/^airIdle$/i), fall: find(/^fall$/i),
      land: find(/^land/i),
      leapL: find(/^leapL$/i), leapR: find(/^leapR$/i),
    };
    // A jump clip is the whole jump: the air pose is from it, by how it's rising or falling (or else from near its top).
    const air = this.clips.air;
    this.jumpMarks = air && /jump/i.test(air.name) ? this.measureJump(air) : null;
    this.airAt = air && air.duration > 0 && /jump/i.test(air.name) ? air.duration * 0.4 : 0;
    const landing = this.clips.land ? this.heights(this.clips.land) : [];
    this.landAt = this.measureTouch(landing);
    const afterTouch = landing.slice(Math.round(this.landAt * 30));
    this.landDip = afterTouch.length ? Math.max(this.hips.rest - Math.min(...afterTouch.map((x) => x.hips)), 0) : 0;
    const stride = (clip: Clip | null) => {
      if (!clip) return null;
      if (!this.strides.has(clip)) this.strides.set(clip, measureStride(clip, model.joints, this.restHeight));
      return this.strides.get(clip);
    };
    this.stride.walk = stride(walk) || 1;
    this.stride.run = stride(run) || this.stride.walk * 1.6;
    this.stride.sprint = stride(sprint) || this.stride.run;
    this.pace.sprint = sprint && sprint.duration > 0 ? this.stride.sprint / sprint.duration : 0;
    this.pace.walk = walk && walk.duration > 0 ? this.stride.walk / walk.duration : 0;
    this.pace.run = run && run.duration > 0 ? this.stride.run / run.duration : 0;
    this.reset();
  }

  /** Forget where it was (a new scene, a jump of the camera): no stride from there to here. */
  reset() {
    this.sneak = new SneakPose();
    this.jump = new JumpPose(this.model.joints, this.index, this.hands, this.clips.airIdle);
    this.phase = this.speedBefore = 0;
    this.landClock = Infinity;
    Object.assign(this.state, { idle: 1, walk: 0, run: 0, sprint: 0, crouch: 0, air: 0, leap: 0, land: 0, speed: 0 });
    this.last = null;
    this.lastUp = null;
    this.facing = null;
    this.fwdBefore = null;
    this.tilt = [0, 0, 0];
    this.lastSkin = null;
    this.dynamics.reset();
  }

  /** A joint's height (in `world`, by default this frame's), figure heights. */
  private heightOf(j: number, m = this.world) {
    const o = j * 16, nm = this.norm;
    return nm[1] * m[o + 12] + nm[5] * m[o + 13] + nm[9] * m[o + 14] + nm[13];
  }
  private restY(j: number) {
    return this.heightOf(j);
  }

  /** The hips' height (the thighs' tops), figure heights. */
  private hipsHeight(m = this.world) {
    const J = this.hips?.joints ?? [];
    return J.length ? J.reduce((s, j) => s + this.heightOf(j, m), 0) / J.length : 0;
  }

  /** A clip's frames (30 a second): the height of the hips (the thighs' tops) and of the lowest foot, figure heights. */
  private heights(clip: Clip): { hips: number; foot: number }[] {
    const J = this.model.joints, pose = new Pose(J.length), world = new Float32Array(this.world.length);
    const out: { hips: number; foot: number }[] = [];
    const left = this.index.get('footL'), right = this.index.get('footR');
    for (let f = 0, n = Math.round(clip.duration * 30); f < n; f++) {
      worldMatrices(J, sampleClip(clip, f / 30, J, pose), world);
      out.push({
        hips: this.hipsHeight(world),
        foot: left !== undefined && right !== undefined ? Math.min(this.heightOf(left, world), this.heightOf(right, world))
          : Math.min(...this.feet.map((ft) => this.heightOf(ft.joint, world))),
      });
    }
    return out;
  }

  /** The frames a clip's feet are off the floor (the lowest foot over where it ends up, standing): the first and the last, or null. */
  private airborne(h: { hips: number; foot: number }[]) {
    const ground = h[h.length - 1].foot;
    const off = h.map((x, f) => (x.foot > ground + 0.02 ? f : -1)).filter((f) => f >= 0);
    return off.length >= 3 ? { first: off[0], last: off[off.length - 1] } : null;
  }

  /**
   * A whole jump's moments: pushing off (the first frame its feet are off
   * the floor), the top (where they're highest) and reaching for the
   * ground (the last frame they're off it).
   */
  private measureJump(clip: Clip) {
    const h = this.heights(clip);
    const air = h.length >= 10 ? this.airborne(h) : null;
    if (!air) return null;
    let top = air.first;
    for (let f = air.first; f <= air.last; f++) if (h[f].foot > h[top].foot) top = f;
    if (!(top > air.first && top < air.last)) return null;
    return { rise: air.first / 30, top: top / 30, touch: air.last / 30 };
  }

  /** Where a landing clip's feet touch: the frame after they're last off the floor, or (none off it) the frame before its hips start to drop; 0 for a pose. */
  private measureTouch(h: { hips: number; foot: number }[]) {
    if (h.length < 4) return 0;
    const air = this.airborne(h);
    if (air) return Math.min(air.last + 1, h.length - 1) / 30;
    const f = h.findIndex((x) => x.hips < h[0].hips - 0.01);
    return f > 0 ? (f - 1) / 30 : 0;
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
    const m = H / HERO_HEIGHT;
    const speed = k.motion ? Math.hypot(k.motion.vel[0], k.motion.vel[2]) * m : Math.hypot(...vel);
    // Match Soar's planted steps to the distance covered during acceleration and against walls.
    const groundSpeed = k.crouch && this.last && dt > 0 ? Math.min(speed, Math.hypot(...vel)) : speed;
    this.last = [...k.feet];
    const pace = { walk: k.walkSpeed, run: k.runSpeed, sprint: k.sprintSpeed };
    const st = this.state;
    if (k.inAir && this.jump.airTime === 0) {
      const left = this.index.get('footL'), right = this.index.get('footR');
      const leftHigher = left !== undefined && right !== undefined && this.heightOf(left) > this.heightOf(right);
      this.jump.launch(speed, pace, leftHigher, !!(k.motion && this.clips.leapL && this.clips.leapR), this.sneak.weight - this.sneak.slide);
    }
    const landingStride = k.inAir ? 0 : this.jump.leap;
    const target = Math.min(groundSpeed, pace.sprint * 1.7) * (k.inAir ? this.jump.leapAmount : 1);
    st.speed += (target - st.speed) * (1 - Math.exp(-dt * 10));
    if (st.speed < 1e-4 * H) st.speed = 0;

    // Face where it's going, or keep facing.
    if (this.facing === null) this.facing = angleOf(face);
    if (k.motion) this.facing = k.motion.yaw;
    else if (target > 0.15 * k.walkSpeed) {
      let d = angleOf(vel) - this.facing;
      d -= TAU * Math.round(d / TAU);
      this.facing += d * (1 - Math.exp(-dt * 12));
    }
    const a = this.facing;
    const fwd: Vec3 = [0, 1, 2].map((i) => Math.sin(a) * east[i] + Math.cos(a) * north[i]) as Vec3;

    const stride = blendGaits(st, pace, this.stride, H);
    st.crouch = this.sneak.lower(k.crouch, dt, !!k.sliding, speed / m, k.inAir);
    this.phase = this.sneak.advance(this.phase, st.speed / stride, target / m, dt, !!k.stealthSprint);
    if (this.jump.airTime > 0 && landingStride > 0.3) {
      this.phase = this.jump.landingPhase(st.speed, k.groundedTime, stride);
    }
    if (this.idleMotion) this.idleTime += dt;

    // In the air, and landing.
    const rise = k.motion ? k.motion.vel[1] : this.lastUp === null || dt <= 0 ? 0 : (dot(k.feet, up) - this.lastUp) / dt / m;
    this.lastUp = dot(k.feet, up);
    if (!k.inAir && this.jump.airTime > 0.15) {
      this.landDepth = this.jump.landingDepth(this.landDip, st.speed, k.walkSpeed, k.landingSpeed, k.runningLanding ? 0.5 : 1, landingStride);
      this.landClock = 0;
    }
    const land = this.clips.land;
    if (land && land.duration > 0) {
      // Played through from where the feet touch, fading out over its last 40% as it stands back up.
      this.landClock += dt;
      const left = land.duration - this.landAt, x = this.landClock / left;
      st.land = x >= 1 ? 0 : this.landDepth * (x < 0.6 ? 1 : 0.5 + 0.5 * Math.cos(((x - 0.6) / 0.4) * Math.PI));
    } else {
      // (A crouching pose: dipped into, springing back.)
      if (this.landClock === 0) st.land = Math.max(st.land, this.landDepth * 0.85);
      this.landClock += dt;
      st.land *= Math.exp(-dt * 5);
      if (st.land < 1e-3) st.land = 0;
    }
    const landed = k.inAir ? null : k.groundedTime;
    st.air = this.jump.advance(dt, k.inAir, rise, k.groundedTime, landingStride);
    st.leap = this.jump.leap * st.air;

    // The pose.
    const J = this.model.joints, P = this.pose, C = this.clips;
    const at = (c: Clip | null, t: number, out: Pose) => (c ? sampleClip(c, t, J, out) : out.rest(J));
    at(C.idle, this.idleTime, P.idle);
    at(C.walk, this.phase * (C.walk?.duration ?? 0), P.walk);
    at(C.run, this.phase * (C.run?.duration ?? 0), P.run);
    at(C.sprint, this.phase * (C.sprint?.duration ?? 0), P.sprint);
    blendPoses(P.ground, [[P.idle, st.idle], [P.walk, st.walk], [P.run, st.run], [P.sprint, st.sprint]]);
    if (st.crouch && this.lowClips) {
      this.phase = this.sneak.blend(dt, target / m, this.phase, this.idleTime, J, P, this.lowClips, this.hands, this.mirrorPose);
    } else this.sneak.stand(st.speed / m);
    if (st.land > 0 && (C.land || C.air)) {
      if (C.land) sampleClip(C.land, Math.min(this.landAt + this.landClock, C.land.duration), J, P.land, false);
      else at(C.air, this.jumpMarks ? this.jumpMarks.touch : this.airAt, P.land);
      blendPoses(P.out, [[P.ground, 1 - st.land], [P.land, st.land]]);
      P.ground.copy(P.out);
    }
    if ((k.inAir || st.air > 1e-3) && C.air) {
      this.jump.pose(P, C.air, this.jumpMarks, C, {
        dt, time: this.idleTime, rise, speed: st.speed / m, clearance: k.clearance, landed, fallback: this.airAt,
      });
      blendPoses(P.out, [[P.ground, 1 - st.air], [P.air, st.air]]);
    } else P.out.copy(P.ground);
    worldMatrices(J, P.out, this.world);

    // On the floor: the lowest foot to where it is at rest (running, only
    // if it's below: a run leaves the ground between strides). In the air,
    // the hips kept no higher than they rest (a jump keyed with its rise:
    // the jumping is the physics').
    let drop = Infinity;
    for (const f of this.feet) drop = Math.min(drop, this.heightOf(f.joint) - f.rest);
    const lift = Math.max(this.hipsHeight() - this.hips.rest, 0);
    let ground = (drop === Infinity ? 0 : (drop < 0 ? drop : drop * (1 - st.run - st.sprint)) * (1 - st.air)) + lift * st.air;

    if (st.crouch && this.lowClips) {
      const toe = Math.min(this.heightOf(this.index.get('toeL')!), this.heightOf(this.index.get('toeR')!));
      ground = this.sneak.support(ground * HERO_HEIGHT, this.hipsHeight() * HERO_HEIGHT, toe * HERO_HEIGHT) / HERO_HEIGHT;
    } else if (st.leap > 1e-3 && Number.isFinite(drop)) {
      ground += (drop - ground) * leapContact(this.jump.leapT, st.leap, landingStride, k.groundedTime);
    }

    ground += this.jump.pushOff(k.clearance) / HERO_HEIGHT;

    // Tilting into it: toward how it speeds up, slows down and turns (its acceleration across the ground, in heights a second²).
    let accel: Vec3 = [0, 0, 0];
    if (this.fwdBefore && dt > 0) {
      const v0 = this.speedBefore, v1 = st.speed, f0 = this.fwdBefore;
      accel = [0, 1, 2].map((i) => (fwd[i] * v1 - f0[i] * v0) / dt / H) as Vec3;
    }
    this.fwdBefore = fwd;
    this.speedBefore = st.speed;
    // Split into pitch (along where it faces) and bank (across it). The whole
    // figure turns about its feet, so a big pitch lifts its toes (leaning
    // back) or heels (forward) off the floor and it looks to float: speeding
    // up leans it forward a little, stopping barely at all (the legs brake a
    // stop, not the body), while a turn can bank it further.
    const lean = accel.map((x) => x * 0.012) as Vec3;
    const lu = dot(lean, up);
    for (let i = 0; i < 3; i++) lean[i] -= lu * up[i];
    const pitch = dot(lean, fwd);
    const bank: Vec3 = [0, 1, 2].map((i) => lean[i] - pitch * fwd[i]) as Vec3;
    const bl = Math.hypot(...bank);
    if (bl > 0.2) for (let i = 0; i < 3; i++) bank[i] *= 0.2 / bl;
    const p = Math.min(Math.max(pitch, -0.02), 0.08);
    const want: Vec3 = [0, 1, 2].map((i) => bank[i] + p * fwd[i]) as Vec3;
    for (let i = 0; i < 3; i++) this.tilt[i] += (want[i] * (1 - st.air) * (1 - st.crouch) - this.tilt[i]) * (1 - Math.exp(-dt * 6));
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
    // The hair and cloth swung where it is in the world, then the mesh skinned.
    this.dynamics.step(dt, this.world, matrix);
    slotMatrices(this.model, this.world, this.skin);
    this.dynamics.writeSlots(this.skin);
    this.layer.up = up;
    // Sorted nearer than they are, the parts near the ground most: the
    // strokes of the ground round and under a foot stay behind it, where
    // sorting by the foot's centre would put those ahead of it in front.
    this.partHeights.forEach((y, i) => {
      const t = Math.min(Math.max((y - 0.08) / 0.27, 0), 1);
      this.layer.near[i] = H * (0.3 + (0.04 - 0.3) * t);
    });

    // Moved: anything changed by more than a hair (a figure standing still costs no redraws).
    let moved = !this.lastSkin;
    const prev = this.lastSkin ??= new Float32Array(this.skin.length + 16);
    for (let i = 0; i < this.skin.length && !moved; i++) moved = Math.abs(this.skin[i] - prev[i]) > 1e-5;
    for (let i = 0; i < 16 && !moved; i++) moved = Math.abs(matrix[i] - prev[this.skin.length + i]) > H * 1e-5;
    if (!moved) return false;
    prev.set(this.skin);
    prev.set(matrix, this.skin.length);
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
