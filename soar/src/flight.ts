/**
 * The wingsuit flyer: walking, jumping, and flying, with no renderer in it
 * (so it can move to sploot's engine as it is). Metres, seconds, y up.
 *
 * Flight is a point mass with lift and drag. The flyer always lies along the
 * air flowing past it (its airflow, its velocity less the wind), pitched up
 * from it by its angle of attack, which the keys set: W dives (a small angle,
 * little lift, fast), S flares (a big one, lots of lift and drag, slow), and
 * left alone it eases back to the angle that glides furthest. A and D bank:
 * the lift tilts with it and turns you. In an updraft the air itself rises
 * and swirls round (riding the updraft's corkscrew): the suit glides in that
 * moving air, so it climbs as fast as the air rises less its own sink,
 * so the airflow comes from further below, and you're carried up with it.
 */

import type { Ragdoll } from './ragdoll';
import { type Block, type Updraft, type Vec3, type World, blockBelow, floorBelow, hitBlock, updraftAir, updraftCentre, windAt, catchOf } from './world';

export type Mode = 'ground' | 'air' | 'flying' | 'crashed';
/**
 * How she lands: a step (slow), a run-out (faster), a diagonal shoulder
 * roll (fast), or a parachute landing fall (dropping hard without the speed
 * to roll: feet, calf, thigh, hip, back); or, after being knocked out, getting
 * up off the ground.
 */
export type Landing = 'soft' | 'run' | 'roll' | 'plf' | 'getup';

export interface Controls {
  forward: boolean; back: boolean; left: boolean; right: boolean;
  /** Sprint on foot, tuck in the air. */
  shift: boolean;
  /** Walk on foot (held). */
  walk?: boolean;
  /** Pressed this step (an edge, not held). */
  jump: boolean;
  /** Space held: flying, the air brake. */
  brake?: boolean;
  /** Which way the camera looks (radians about y; 0 looks along +z), for walking. */
  cameraYaw: number;
}

const G = 9.81;
const BODY_RADIUS = 0.35;

// Aerodynamics, per unit mass: 0.5 · air density · wing area / mass.
const K_AREA = 0.0045;
const CL_SLOPE = 2.6; // per radian
const CD0 = 0.07;
const CD_INDUCED = 0.33;
const AOA_DIVE = 0.04, AOA_GLIDE = 0.22, AOA_FLARE = 0.6;
const BANK_MAX = 1.15;
/** The air brake's extra drag coefficient. */
const AIR_BRAKE = 1.3;
/** Touching down slower than this (m/s) she lands in a crouch; slower than LAND_RUN she runs it out; faster, she rolls. */
const LAND_SOFT = 30, LAND_RUN = 52;
/** Coming down faster than this (m/s) without the speed to roll: a parachute landing fall. */
const PLF_DROP = 13;
/** How long a roll and a parachute landing fall take (s), her feet out of her control meanwhile. */
export const LANDING_TIME = { roll: 0.95, plf: 1.8, getup: 2.6 };
/** How hard she brakes on her feet (m/s²). */
const BRAKE = 6.5;
/** How fast a full bank turns you, beyond the lift's turn (radians a second). */
const TURN_RATE = 0.9;
/** How fast an updraft turns her round with it, gripping fully (radians a second). */
/** The most an updraft curves her path along its spiral (radians a second): her own full bank turns her faster. */
const ASSIST_RATE = 0.8;
/** How much of an updraft's swirl turns her with it (0-1). */
const SWEEP = 0.85;
/** How long her turn rate takes to follow what's asked of it (s): the momentum in a turn. */
const SPIN_LAG = 0.35;
/** In an updraft she climbs as fast as the air rises less this (m/s), up to CLIMB_MAX. */
const CLIMB_SINK = 8, CLIMB_MAX = 110;

const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: Vec3): Vec3 => { const l = len(v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const mix = (a: Vec3, sa: number, b: Vec3, sb: number): Vec3 => [a[0] * sa + b[0] * sb, a[1] * sa + b[1] * sb, a[2] * sa + b[2] * sb];
const ease = (x: number, to: number, rate: number, dt: number) => x + (to - x) * (1 - Math.exp(-rate * dt));

export class Flyer {
  mode: Mode = 'ground';
  /** The hips. */
  pos: Vec3 = [0, 0, 0];
  vel: Vec3 = [0, 0, 0];
  /** Heading about y (0 faces +z). */
  yaw = 0;
  /** Angle of attack and bank, flying. */
  aoa = AOA_GLIDE;
  bank = 0;
  /** The bank an updraft's steering puts her in (shown, not flown), and the bank shown: hers and that together. */
  guideBank = 0;
  /** How fast she's turning (radians a second): eased toward what's asked, so a turn has momentum. */
  spin = 0;
  visualBank = 0;
  /** How far she's inside an updraft (0-1): its swirl acts only along her path there. */
  inAlong = 0;
  tuck = 0;
  /** The air brake, 0 (off) to 1 (spread full into the wind), eased. */
  airBrake = 0;
  /** The wingsuit's spread, 0 (closed) to 1 (open), eased. */
  suit = 0;
  /** The body's axes in the world while flying: where its head points and where its back faces. */
  bodyForward: Vec3 = [0, 0, 1];
  bodyUp: Vec3 = [0, 1, 0];
  /** The air rising where you are (m/s), and the airflow's speed. */
  lift = 0;
  /** The air's velocity where you are (m/s; updrafts rise and swirl), the updraft you're in and how strong it is there (0-1). */
  wind: Vec3 = [0, 0, 0];
  updraft: Updraft | null = null;
  updraftShare = 0;
  airspeed = 0;
  /** Walk cycle phase (in strides), and how long in the current mode. */
  stride = 0;
  modeTime = 0;
  /** Hips over the soles, standing (m; set from the character once it's loaded). */
  hip = 0.95;
  /** Walking, running and sprinting pace (m/s; set from the character's clips). */
  walkSpeed = 1.8;
  runSpeed = 3.6;
  sprintSpeed = 6;
  /** Where the hips were before the last step: the picture's drawn between that and pos (renderPos), so it doesn't stutter at the frame rate. */
  prevPos: Vec3 = [0, 0, 0];
  renderPos: Vec3 | null = null;
  /** How the last touchdown went (by its speed): a crouch, running it out, or a roll; and its speed (m/s). */
  landing: Landing = 'soft';
  landSpeed = 0;
  /** Braking on her feet (a landing's speed being shed). */
  braking = false;
  /** How hard she came down at the last touchdown (m/s, down). */
  landDrop = 0;
  /** Why the last flight ended, for the HUD. */
  message = '';
  /** How long she's been tumbling. */
  crashTimer = 0;
  /** The ragdoll while she's tumbling (built by the character, from where her joints are), and how fast she was going when she hit. */
  ragdoll: Ragdoll | null = null;
  crashVel: Vec3 = [0, 0, 0];
  /** Just come round on the ground (the character plays her getting up). */
  getUp = false;

  constructor(readonly world: World) {
    this.checkpoint = world.spawn;
    this.respawn();
  }

  /** Where you start again after a crash or R: the tower, or the last sky platform you landed on. */
  checkpoint: { pos: Vec3; yaw: number };
  /** The sky platforms landed on so far (indices into world.blocks). */
  readonly landed = new Set<number>();
  /** The platform just landed on, for the HUD (cleared once it's shown). */
  justLanded: Block | null = null;

  /** Back to the tower, the checkpoint too. */
  toTower() {
    this.checkpoint = this.world.spawn;
    this.respawn();
  }

  respawn() {
    const s = this.checkpoint;
    this.pos = [s.pos[0], s.pos[1] + this.hip, s.pos[2]];
    this.vel = [0, 0, 0];
    this.yaw = s.yaw;
    this.bank = 0; this.aoa = AOA_GLIDE; this.suit = 0; this.tuck = 0;
    this.bodyForward = [Math.sin(this.yaw), 0, Math.cos(this.yaw)];
    this.bodyUp = [0, 1, 0];
    this.prevPos = [...this.pos];
    this.ragdoll = null;
    this.setMode('ground');
  }

  private setMode(m: Mode) { if (m !== this.mode) { this.mode = m; this.modeTime = 0; } }

  /** Height of the hips above whatever is under them. */
  get altitude() { return this.pos[1] - floorBelow(this.world, this.pos[0], this.pos[1], this.pos[2]); }

  step(c: Controls, dt: number) {
    this.prevPos = [...this.pos];
    this.modeTime += dt;
    const wind = windAt(this.world, this.pos[0], this.pos[1], this.pos[2]);
    this.wind = wind.v; this.lift = wind.v[1]; this.updraft = wind.updraft; this.updraftShare = wind.share;
    switch (this.mode) {
      case 'ground': this.walk(c, dt); break;
      case 'air': this.fall(c, dt); break;
      case 'flying': this.fly(c, dt); break;
      case 'crashed': this.tumble(dt); break;
    }
    // (On her feet the suit's pose is gone in a moment: arms spread while she runs would read as a T-pose.)
    this.suit = ease(this.suit, this.mode === 'flying' ? 1 : 0, this.mode === 'flying' ? 6 : this.mode === 'ground' ? 16 : 4, dt);
  }

  /** In the middle of a roll or a parachute landing fall (her feet not hers to steer). */
  get busy() {
    return (this.landing === 'roll' || this.landing === 'plf' || this.landing === 'getup') && this.mode === 'ground' && this.modeTime < LANDING_TIME[this.landing];
  }

  private walk(c: Controls, dt: number) {
    if (this.busy) {
      // (Carried on by the speed she landed with, slowing; no keys, no jumping.)
      const hs = Math.hypot(this.vel[0], this.vel[2]), k = Math.max(0, hs - BRAKE * 1.3 * dt) / Math.max(hs, 1e-6);
      this.vel[0] *= k; this.vel[2] *= k;
      this.braking = false;
      this.moveFeet(dt);
      return;
    }
    const fx = (c.forward ? 1 : 0) - (c.back ? 1 : 0);
    const sx = (c.right ? 1 : 0) - (c.left ? 1 : 0);
    // Forward is the camera's, right its right (its right is -x when it looks along +z).
    const cy = c.cameraYaw;
    let wx = Math.sin(cy) * fx - Math.cos(cy) * sx;
    let wz = Math.cos(cy) * fx + Math.sin(cy) * sx;
    const wl = Math.hypot(wx, wz);
    const speed = c.shift ? this.sprintSpeed : c.walk ? this.walkSpeed : this.runSpeed;
    if (wl > 0) { wx = (wx / wl) * speed; wz = (wz / wl) * speed; }
    // Coming in faster than she can run (a landing), she brakes over a few
    // strides, steering a little, rather than stopping dead.
    const hs = Math.hypot(this.vel[0], this.vel[2]);
    this.braking = hs > this.sprintSpeed + 0.3 || (this.braking && hs > Math.max(Math.hypot(wx, wz), 1) + 0.3);
    if (this.braking) {
      const k = Math.max(0, hs - BRAKE * dt) / hs;
      this.vel[0] *= k; this.vel[2] *= k;
      if (wl > 0) {
        // (A little steering: the velocity turned toward the keys, at most 0.6 radians a second.)
        const want = Math.atan2(wx, wz), now = Math.atan2(this.vel[0], this.vel[2]);
        let d = want - now; d = Math.atan2(Math.sin(d), Math.cos(d));
        const t = Math.max(-0.6 * dt, Math.min(0.6 * dt, d)), n = Math.hypot(this.vel[0], this.vel[2]);
        this.vel[0] = Math.sin(now + t) * n; this.vel[2] = Math.cos(now + t) * n;
      }
    } else {
      this.vel[0] = ease(this.vel[0], wx, 10, dt);
      this.vel[2] = ease(this.vel[2], wz, 10, dt);
    }
    const nhs = Math.hypot(this.vel[0], this.vel[2]);
    if (nhs > 0.3) {
      const want = Math.atan2(this.vel[0], this.vel[2]);
      let d = want - this.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * (1 - Math.exp(-12 * dt));
    }
    // Stride length grows with pace: about 1.4 m walking, 2.6 running.
    this.stride += (nhs * dt) / (1.1 + nhs * 0.23);
    this.moveFeet(dt);
    if (c.jump) {
      this.vel[1] = 5.2;
      this.pos[1] += 0.05;
      this.setMode('air');
    }
  }

  /** Moves along the ground, kept out of the blocks' sides, falling off an edge. */
  private moveFeet(dt: number) {
    const p = this.pos;
    p[0] += this.vel[0] * dt; p[2] += this.vel[2] * dt;
    this.pushOut();
    const feet = p[1] - this.hip;
    const floor = floorBelow(this.world, p[0], feet + 0.4, p[2], -0.05);
    if (floor < feet - 0.25) { this.vel[1] = 0; this.setMode('air'); }
    else { p[1] = floor + this.hip; this.vel[1] = 0; }
  }

  /** Out of any block whose side we're in (sideways only: tops are floors). */
  private pushOut() {
    const p = this.pos, r = BODY_RADIUS;
    for (const b of this.world.blocks) {
      const feet = p[1] - this.hip;
      if (feet >= b.max[1] - 0.3 || p[1] + 0.8 <= b.min[1]) continue;
      if (p[0] <= b.min[0] - r || p[0] >= b.max[0] + r || p[2] <= b.min[2] - r || p[2] >= b.max[2] + r) continue;
      const pen = [p[0] - (b.min[0] - r), b.max[0] + r - p[0], p[2] - (b.min[2] - r), b.max[2] + r - p[2]];
      const i = pen.indexOf(Math.min(...pen));
      if (i === 0) { p[0] = b.min[0] - r; this.vel[0] = Math.min(0, this.vel[0]); }
      if (i === 1) { p[0] = b.max[0] + r; this.vel[0] = Math.max(0, this.vel[0]); }
      if (i === 2) { p[2] = b.min[2] - r; this.vel[2] = Math.min(0, this.vel[2]); }
      if (i === 3) { p[2] = b.max[2] + r; this.vel[2] = Math.max(0, this.vel[2]); }
    }
  }

  /** In the air with the suit shut: a jump or a fall. Space opens it; it opens by itself once you're falling fast. */
  private fall(c: Controls, dt: number) {
    const v = this.vel;
    const W = this.wind;
    const rel: Vec3 = [v[0] - W[0], v[1] - W[1], v[2] - W[2]];
    const drag = 0.0032 * len(rel);
    v[0] -= rel[0] * drag * dt; v[1] -= (G + rel[1] * drag) * dt; v[2] -= rel[2] * drag * dt;
    // A little steering.
    const fx = (c.forward ? 1 : 0) - (c.back ? 1 : 0);
    v[0] += Math.sin(this.yaw) * fx * 2 * dt; v[2] += Math.cos(this.yaw) * fx * 2 * dt;
    this.pos[1] += v[1] * dt;
    this.moveFeet2(dt);
    if (this.mode !== 'air') return;
    const high = this.altitude > 6;
    if ((c.jump && high) || (v[1] < -9 && high)) this.openSuit();
  }

  /** The air's horizontal move and landing, for a jump or a fall. */
  private moveFeet2(dt: number) {
    const p = this.pos;
    p[0] += this.vel[0] * dt; p[2] += this.vel[2] * dt;
    this.pushOut();
    const feet = p[1] - this.hip;
    const floor = floorBelow(this.world, p[0], feet + Math.max(0.3, -this.vel[1] * dt * 2), p[2], -0.05);
    if (this.vel[1] <= 0 && feet <= floor) {
      if (this.vel[1] < -22) return this.crash('Hit the ground too hard');
      this.landDrop = -this.vel[1]; this.landing = this.landDrop > PLF_DROP ? 'plf' : 'soft'; this.landSpeed = 0;
      p[1] = floor + this.hip; this.vel[1] = 0;
      this.setMode('ground');
      this.touchedDown();
    }
  }

  /**
   * An updraft helps; it never takes over. Inside it, its swirl only acts
   * along her path (a tailwind flying with it, a headwind against), never
   * across it, so she turns exactly where she steers and carries her
   * momentum through the turn (inAlong). It curves her gently along its
   * spiral and in toward its riding radius, a turn her own bank always
   * overpowers; she climbs as the air rises; and she's carried with its
   * corkscrew. None of it depends on her keys: steering never costs her lift
   * or speed. Out in its catch, the air drawn in toward it just drifts her
   * that way and curves her gently toward it (half the help at most, fading
 * out by its catch: three radii, or 260 m past its wall). She banks into the curve it adds, so the help shows.
   */
  private guide(_c: Controls, dt: number): number {
    const u = this.updraft;
    let turnRate = 0;
    if (u && this.suit >= 0.1) turnRate = this.assist(u, dt);
    else this.inAlong = ease(this.inAlong, 0, 6, dt);
    // (Banked as the curve it adds needs, at this speed: tan(bank) = speed × turn rate / g.)
    const want = Math.max(-1.1, Math.min(1.1, Math.atan((-turnRate * this.airspeed) / G)));
    this.guideBank = ease(this.guideBank, want, 4, dt);
    return turnRate;
  }

  /** Updraft u's help this step; returns the turn it asks of her (radians a second), added to her own. */
  private assist(u: Updraft, dt: number) {
    const p = this.pos, v = this.vel;
    const [cx, cz] = updraftCentre(u, p[1]);
    const dx = p[0] - cx, dz = p[2] - cz, d = Math.max(Math.hypot(dx, dz), 1e-3), r = d / u.radius;
    // How far in she is: fully inside its wall, fading out past it.
    const k = (1 - Math.min(1, Math.max(0, (r - 1) / 0.35))) * this.suit;
    this.inAlong = ease(this.inAlong, k, 6, dt);
    // Out in its catch, a gentler curve toward it (half at most, fading to nothing CATCH radii out).
    const near = Math.max(k, 0.5 * Math.pow(1 - Math.min(1, Math.max(0, (r - 1) / (catchOf(u) - 1))), 0.7) * this.suit);
    if (near < 0.01) return 0;
    // Climbing as the air rises, less what the suit sinks through it.
    const climb = Math.min(CLIMB_MAX, this.wind[1] - CLIMB_SINK);
    if (k > 0 && climb > v[1]) v[1] += (climb - v[1]) * (1 - Math.exp(-3 * k * dt));
    // Carried along with its corkscrew as she climbs it.
    if (v[1] > 0 && u.kind !== 'rail') {
      const [nx, nz] = updraftCentre(u, p[1] + v[1] * dt);
      p[0] += (nx - cx) * k; p[2] += (nz - cz) * k;
    }
    // The curve it adds: toward its spiral (or up a rail's line) and the riding radius, at most ASSIST_RATE.
    const hs = Math.hypot(v[0], v[2]);
    if (hs < 1) return 0;
    let wx: number, wz: number;
    if (u.kind === 'rail') {
      const tl = Math.hypot(u.tilt[0], u.tilt[1]) || 1, ux = u.tilt[0] / tl, uz = u.tilt[1] / tl;
      const along = dx * ux + dz * uz, ox = dx - ux * along, oz = dz - uz * along;
      wx = ux - ox / u.radius; wz = uz - oz / u.radius;
    } else {
      const sign = u.swirl >= 0 ? 1 : -1, off = (d - u.ride * u.radius) / u.radius;
      wx = sign * (-dz / d) - (dx / d) * off * 1.5; wz = sign * (dx / d) - (dz / d) * off * 1.5;
    }
    const heading = Math.atan2(v[0], v[2]);
    let turn = Math.atan2(wx, wz) - heading;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    // (Asking to close the gap in about half a second, at most ASSIST_RATE.)
    const curve = Math.max(-ASSIST_RATE * near, Math.min(ASSIST_RATE * near, turn * 2));
    // And swept round with its swirl: the air's turn round its middle passed to her
    // (moving with it, her heading turns at -swirl speed ÷ distance), inside it.
    const air = updraftAir(u, p[0], p[1], p[2]);
    const sweep = air && k > 0 ? (-air.swirl / d) * SWEEP * k : 0;
    return curve + sweep;
  }

  /** On the ground again: a sky platform becomes the checkpoint. */
  private touchedDown() {
    const p = this.pos;
    const b = blockBelow(this.world, p[0], p[1] - this.hip + 0.05, p[2]);
    if (!b || b.kind !== 'platform') return;
    const i = this.world.blocks.indexOf(b);
    if (!this.landed.has(i)) { this.landed.add(i); this.justLanded = b; }
    this.checkpoint = { pos: [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2], yaw: this.yaw };
  }

  private tuckArmed = false;
  private brakeArmed = false;

  private openSuit() {
    this.tuckArmed = false;
    this.brakeArmed = false;
    this.aoa = AOA_GLIDE; this.bank = 0; this.spin = 0;
    this.setMode('flying');
  }

  private fly(c: Controls, dt: number) {
    const v = this.vel;
    // Steering: the angle of attack and the bank ease toward where the keys hold them.
    // Left alone in a steep dive (just jumped, say), it pulls out by itself.
    // (Inside an updraft its swirl acts only along her path, a tailwind or a headwind, never pushing her across it.)
    const W: Vec3 = [...this.wind];
    if (this.inAlong > 0) {
      const hs = Math.hypot(v[0], v[2]);
      if (hs > 1) {
        const ux = v[0] / hs, uz = v[2] / hs, along = W[0] * ux + W[2] * uz, g = this.inAlong;
        W[0] = W[0] * (1 - g) + ux * along * g; W[2] = W[2] * (1 - g) + uz * along * g;
      }
    }
    const vAir = [v[0] - W[0], v[1] - W[1], v[2] - W[2]];
    const steep = Math.max(0, -vAir[1] / Math.max(len(vAir as Vec3), 0.5) - 0.45) / 0.55;
    const glide = AOA_GLIDE + (AOA_FLARE - AOA_GLIDE) * Math.min(1, steep);
    const bankTo = ((c.right ? 1 : 0) - (c.left ? 1 : 0)) * BANK_MAX;
    this.bank = ease(this.bank, bankTo, 3.5, dt);
    // Banked, it pulls harder too, so the turn is tight rather than a slide.
    const pull = 0.3 * Math.abs(Math.sin(this.bank));
    const aoaTo = c.forward && !c.back ? AOA_DIVE : c.back && !c.forward ? AOA_FLARE : Math.min(AOA_FLARE, glide + pull + 0.25 * this.airBrake);
    this.aoa = ease(this.aoa, aoaTo, 4, dt);
    // (Shift still held from a sprint off the edge doesn't tuck as the suit opens.)
    if (!c.shift) this.tuckArmed = true;
    this.tuck = ease(this.tuck, c.shift && this.tuckArmed ? 1 : 0, 4, dt);
    // (Space held, once it's been let go after opening the suit.)
    if (!c.brake) this.brakeArmed = true;
    this.airBrake = ease(this.airBrake, c.brake && this.brakeArmed ? 1 : 0, 5, dt);

    // The airflow, and the heading it goes (kept while it's near vertical).
    const air: Vec3 = [v[0] - W[0], v[1] - W[1], v[2] - W[2]];
    const s = Math.max(len(air), 0.5);
    const d: Vec3 = [air[0] / s, air[1] / s, air[2] / s];
    if (Math.hypot(d[0], d[2]) > 0.25) this.yaw = Math.atan2(d[0], d[2]);
    const right: Vec3 = [-Math.cos(this.yaw), 0, Math.sin(this.yaw)];
    const up0 = norm(cross(right, d));
    const liftDir = mix(up0, Math.cos(this.bank), right, Math.sin(this.bank));

    // Lift and drag, the suit's area shrunk as it opens and as you tuck.
    const area = K_AREA * this.suit * (1 - 0.55 * this.tuck);
    const cl = this.aoa < 0.6 ? CL_SLOPE * this.aoa : Math.max(0.4, CL_SLOPE * 0.6 - (this.aoa - 0.6) * 3);
    // (The air brake: everything spread flat into the wind, a lot more drag.)
    const cd = CD0 * (1 - 0.4 * this.tuck) + CD_INDUCED * cl * cl + AIR_BRAKE * this.airBrake;
    const q = area * s * s;
    // The body's own drag, falling before the suit's open.
    const body = 0.0032 * s * s * (1 - this.suit);
    const L = q * cl, D = q * cd + body;
    v[0] += (liftDir[0] * L - d[0] * D) * dt;
    v[1] += (liftDir[1] * L - d[1] * D - G) * dt;
    v[2] += (liftDir[2] * L - d[2] * D) * dt;

    // Banking turns you round too, more than the lift alone would (an arcade
    // turn: tight enough to circle in an updraft, with no speed lost).
    // Her turn has momentum: the rate she's turning at (spin) eases toward what
    // her bank and an updraft's curve ask for, so a turn builds as she banks
    // and unwinds as she levels out, and a rotation built riding round an
    // updraft carries on a moment after she leaves it.
    const assist = this.guide(c, dt);
    const ask = -TURN_RATE * Math.sin(this.bank) / Math.sin(BANK_MAX) * this.suit + assist;
    this.spin += (ask - this.spin) * (1 - Math.exp(-dt / SPIN_LAG));
    if (this.spin) {
      const ca = Math.cos(this.spin * dt), sa = Math.sin(this.spin * dt);
      const ax = v[0] - W[0], az = v[2] - W[2];
      v[0] = W[0] + ax * ca + az * sa;
      v[2] = W[2] - ax * sa + az * ca;
    }

    // (Her body banked as she banks, and into the turns an updraft makes too.)
    this.visualBank = Math.max(-1.25, Math.min(1.25, this.bank + this.guideBank * (1 - Math.abs(this.bank) / BANK_MAX)));
    const shown = mix(up0, Math.cos(this.visualBank), right, Math.sin(this.visualBank));
    // (Her nose pitched up from the airflow by the angle of attack but not swung into the bank: she faces where she's going.)
    this.bodyForward = norm(mix(d, Math.cos(this.aoa), up0, Math.sin(this.aoa)));
    // Inside an updraft she lies along the way it's carrying her (up its spiral,
    // steeply up a jet), not along the air rushing up past her.
    if (this.inAlong > 0.01) {
      const vl = len(v);
      if (vl > 1) this.bodyForward = norm(mix(this.bodyForward, 1 - 0.85 * this.inAlong, [v[0] / vl, v[1] / vl, v[2] / vl], 0.85 * this.inAlong));
    }
    {
      // (Her back faces the banked lift's way, square to where she faces.)
      const f = this.bodyForward, k = shown[0] * f[0] + shown[1] * f[1] + shown[2] * f[2];
      this.bodyUp = norm([shown[0] - f[0] * k, shown[1] - f[1] * k, shown[2] - f[2] * k]);
    }
    this.airspeed = s;

    const p = this.pos;
    p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;

    // Touching down: a block's top or the ground under the belly.
    const floor = floorBelow(this.world, p[0], p[1] + 1, p[2]);
    if (p[1] - floor < 0.6) {
      const speed = len(v);
      // Forgiving: anything not coming down steeply, nor flat out, lands, the
      // speed shed into a short skid (so a platform's long enough to stop on).
      // How she lands goes by how fast she comes in: slow, a crouch; faster, she
      // runs it out; fast, she tucks and rolls.
      if (speed < 95 && v[1] > -25) {
        this.landDrop = -v[1];
        p[1] = floor + this.hip; v[1] = 0;
        // (Fast, a shoulder roll; a hard drop that isn't fast enough to roll, a parachute landing fall; else a step or a run-out.)
        this.landing = speed >= LAND_RUN ? 'roll' : this.landDrop > PLF_DROP ? 'plf' : speed < LAND_SOFT ? 'soft' : 'run';
        this.landSpeed = speed;
        // (What she keeps of the speed, to brake off on her feet.)
        const out = this.landing === 'soft' ? 5 : this.landing === 'run' ? 12 : this.landing === 'plf' ? 4 : 11;
        const hs = Math.hypot(v[0], v[2]), keep = Math.min(1, out / Math.max(hs, 1e-3));
        v[0] *= keep; v[2] *= keep;
        this.message = '';
        this.setMode('ground');
        this.touchedDown();
      } else this.crash(v[1] <= -25 ? `Came down too steeply (${Math.round(-v[1])} m/s)` : `Hit the ground at ${Math.round(speed * 3.6)} km/h`);
      return;
    }
    const hit = hitBlock(this.world, p[0], p[1], p[2], 0.5);
    if (hit) this.crash(hit.kind === 'platform' ? 'Flew into the side of a platform' : hit.kind === 'tower' ? 'Flew into the tower' : 'Flew into a rock');
  }

  /**
   * Hitting something: she goes limp, a ragdoll (the character builds it
   * from where her joints are, carrying this velocity: `ragdoll`), tumbles,
   * and comes round (wake).
   */
  private crash(why: string) {
    this.message = why;
    this.crashVel = [...this.vel];
    this.ragdoll = null;
    this.crashTimer = 0;
    this.setMode('crashed');
  }

  /** Ragdolling: the body stepped, followed; then up again, on her feet or flying. */
  private tumble(dt: number) {
    this.crashTimer += dt;
    const r = this.ragdoll;
    if (!r) {
      // (No body yet, or no character to build one from: a short pause, then back to the checkpoint.)
      if (this.crashTimer > 2) this.respawn();
      return;
    }
    r.step(dt);
    const was = this.pos;
    this.pos = r.centre;
    this.vel = [(this.pos[0] - was[0]) / dt, (this.pos[1] - was[1]) / dt, (this.pos[2] - was[2]) / dt];
    const speed = r.speed(dt), high = this.altitude > 15;
    // Coming round: in the air after a second's tumble (the suit opens again
    // and she flies on); on the ground once she's (nearly) stopped, or after
    // six seconds whatever.
    if (high && this.crashTimer > 1.6) this.wake('flying');
    else if (!high && this.crashTimer > 1.5 && (speed < 1.5 || this.crashTimer > 6)) this.wake('ground');
  }

  private wake(to: 'flying' | 'ground') {
    this.ragdoll = null;
    this.message = '';
    const v = this.vel, hs = Math.hypot(v[0], v[2]);
    if (hs > 1) this.yaw = Math.atan2(v[0], v[2]);
    if (to === 'flying') {
      // (Still against what she hit: pushed clear of it, facing away, so she doesn't fly straight back in.)
      const p = this.pos, near = hitBlock(this.world, p[0], p[1], p[2], 5);
      if (near) {
        const pen = [p[0] - near.min[0], near.max[0] - p[0], p[2] - near.min[2], near.max[2] - p[2]].map((d) => Math.abs(d));
        const i = pen.indexOf(Math.min(...pen));
        const n: [number, number] = i === 0 ? [-1, 0] : i === 1 ? [1, 0] : i === 2 ? [0, -1] : [0, 1];
        if (i === 0) p[0] = near.min[0] - 6; else if (i === 1) p[0] = near.max[0] + 6; else if (i === 2) p[2] = near.min[2] - 6; else p[2] = near.max[2] + 6;
        this.prevPos = [...p];
        v[0] = n[0] * 14; v[2] = n[1] * 14;
        this.yaw = Math.atan2(n[0], n[1]);
      }
      this.aoa = AOA_GLIDE; this.bank = 0; this.suit = 0; this.tuckArmed = false; this.spin = 0;
      this.setMode('flying');
      return;
    }
    const floor = floorBelow(this.world, this.pos[0], this.pos[1] + 0.5, this.pos[2]);
    this.pos = [this.pos[0], floor + this.hip, this.pos[2]];
    this.prevPos = [...this.pos];
    this.vel = [0, 0, 0];
    // (She gets up slowly: from lying, knees under her, up on one knee, then standing.)
    this.landing = 'getup'; this.landDrop = 0;
    this.setMode('ground');
  }
}
