import type { Character } from './character';
import { ATTACKS, type Flyer, type Mode } from './flight';
import { WALL_LEAP } from './wallClimb';
import { climbReach } from './ledge';
import { WHISTLE } from './mounting';
import type { Sound } from './sound';

// Seconds from touchdown to the palms, shoulder, hips and first boot back
// under her. The shoulder clip and the two keyed rolls turn at different rates.
const ROLL_CONTACTS = {
  shoulder: [0.05, 0.205, 0.265, 0.33],
  dive: [0.095, 0.24, 0.29, 0.35],
  tuck: [0.105, 0.215, 0.27, 0.315],
} as const;

/** Body sounds follow simulation time. Only the walking stride needs the
 * rendered pose, since it blends several clips and follows a moving floor. */
export class ActionSounds {
  private swung?: object;
  private seated?: object;
  private whistled?: object;
  private lifted = { L: false, R: false };
  private scrapeIn = 0;

  constructor(private readonly sound: Pick<Sound, 'play'>) {}

  /** Immediately after each movement step, before incoming damage. Changes
   * made between steps (reset, teleport, noclip) aren't physical contacts. */
  step(f: Flyer, before: Mode, jump: boolean, dt: number) {
    const { mode, vel, execution, climb, walrus } = f;
    if (!f.sliding) this.scrapeIn = 0;
    else if ((this.scrapeIn -= dt) <= 0) {
      // Overlap short scuffs so they fade with speed and stop on takeoff.
      const speed = Math.min(1, Math.hypot(vel[0], vel[2]) / f.sprintSpeed);
      this.sound.play('slide', speed, { rate: 0.8 + 0.24 * speed });
      this.scrapeIn += 0.14;
    }
    if (f.noclip) return;
    if (mode === 'crashed' && before !== mode) {
      this.sound.play('slam');
      this.sound.play('concrete', 0.65);
    }

    if (f.wall) {
      if (!f.wall.age && !f.wall.uphill) this.sound.play('bump', 0.6);
      const t = f.wall.leap?.time ?? 0;
      if (t - dt < WALL_LEAP.push && t >= WALL_LEAP.push) this.sound.play('jump', 0.85);
      if (t - dt < WALL_LEAP.catch && t >= WALL_LEAP.catch) this.sound.play('bump', 0.7);
      if (f.wall.planted) this.sound.play('step', 0.42);
    } else if (mode === 'air' && !climb) {
      if (before === 'ground' && (jump || f.jumpKick || execution)) {
        const run = Math.min(1, Math.hypot(vel[0], vel[2]) / f.sprintSpeed);
        this.sound.play('jump', 0.8 + 0.3 * run, { rate: 1 + 0.08 * run });
      } else if (before === 'mounted') {
        this.sound.play('bump', 0.55);
        this.sound.play('rustle');
      } else if (execution?.phase === 'swoop' && f.chainCount) {
        // Only a crossing with a planted foot has a push off concrete.
        if (execution.plant) {
          if (execution.t >= execution.lead && execution.t - dt < execution.lead) this.sound.play('jump');
        } else if (execution.t <= dt) this.sound.play('rustle');
      }
    }

    if (climb) {
      if (climbReach(climb, climb.previous) < 1 && climbReach(climb, climb.time) >= 1) {
        this.sound.play('bump', 0.55, { rate: 1.25 });
      }
      for (const at of [0.64, 0.97]) {
        if (climb.previous < at && climb.time >= at) this.sound.play('step', 0.65);
      }
    }
    if (walrus) {
      // On foot her hand comes up to her mouth before the call.
      if (walrus !== this.whistled && (mode !== 'ground' || walrus.age >= WHISTLE.contact)) {
        this.whistled = walrus;
        this.sound.play('whistle');
      }
      const e = walrus.entry;
      if (e && e !== this.seated && e.phase >= e.move.seat) {
        this.seated = e;
        this.sound.play('bump', 0.75 + 0.45 * e.impact, { rate: 0.85 });
      }
      if (walrus.bounceSpeed > 0) {
        const hard = Math.min(1, walrus.bounceSpeed / 40);
        const [x, y, z] = walrus.seat;
        const distance = Math.hypot(x - f.pos[0], y - f.pos[1], z - f.pos[2]);
        this.sound.play('balloon', (0.33 + 0.87 * hard) * 8 / Math.max(8, distance), { far: distance / 80 });
      }
    }

    if (mode === 'ground') {
      // Finishing a climb and returning from below the clouds both clear
      // the impact speeds. Neither is an airborne landing.
      if ((before === 'air' || before === 'flying') && (f.landDrop > 0 || f.landSpeed > 0)) {
        const hard = Math.min(1, f.landDrop / 14 + f.landSpeed / 75);
        const single = f.landing === 'run' || (f.landing === 'roll' && !f.rollStop);
        this.sound.play(single ? 'step' : 'land', 0.85 + 0.65 * hard, { rate: 1 - 0.14 * hard });
      }
      const crossed = (t: number) => f.modeTime >= t && f.modeTime - dt < t;
      if (f.landing === 'roll' && f.busy) {
        const [palms, shoulder, hips, boot] = ROLL_CONTACTS[f.rollStyle];
        if (crossed(f.rollStop ? 0.04 : palms)) this.sound.play('roll');
        if (crossed(shoulder)) this.sound.play('bump', 1.1, { rate: 0.9 });
        if (crossed(hips)) this.sound.play('bump', 0.75);
        if (crossed(boot)) this.sound.play('step', 1.05);
      } else if (f.flightLanding && (f.landing === 'fourpoint' || f.landing === 'soft') && crossed(0.085)) {
        this.sound.play('bump', f.landing === 'fourpoint' ? 0.8 : 0.5, { rate: 1.3 });
      }
      const plant = f.attack?.aim ?? f.attack?.step;
      if (plant && plant.travel > 0.15 && plant.elapsed >= plant.plantAt && plant.elapsed - dt < plant.plantAt) {
        this.sound.play('step', 0.85);
      }
    }

    // The swing peaks about 50 ms into the recording. Begin on the
    // final drive, even when the approach has stretched the windup.
    const { attack, jumpKick, flyby } = f;
    const move = attack ?? jumpKick ?? execution ?? flyby;
    if (!move || this.swung === move) return;
    const remaining = attack ? ATTACKS[attack.move].hits - attack.time
      : jumpKick ? jumpKick.hits - jumpKick.time
      : execution?.phase === 'swoop' ? execution.time - execution.t
      : flyby ? -flyby.t : Infinity;
    if (remaining > 0 && remaining <= 0.095) {
      this.swung = move;
      this.sound.play('swing', 1, { rate: flyby ? 0.84 : jumpKick ? 0.92 : 1 });
    }
  }

  stride(f: Flyer, pose: Pick<Character, 'state' | 'bootClearance'>) {
    const { speed, jump, fall } = pose.state;
    const a = f.attack;
    const planted = a && (!a.advancing || (!a.landed && (a.aim || a.step)));
    if (f.mode !== 'ground' || f.sliding || f.busy || f.jumpKick || planted || speed < 0.4 || jump + fall > 0.3 ||
        (!f.vel[0] && !f.vel[2])) {
      this.lifted.L = this.lifted.R = false;
      return;
    }
    for (const side of ['L', 'R'] as const) {
      const gap = pose.bootClearance(f, side);
      // Allow a little sole flex. Require a fresh lift before that boot
      // can sound again, even if the other boot is still on the ground.
      // The lead boot rocks back onto its heel as the leap blends out.
      // Touchdown already sounded it. Only the raised trailing leg has a
      // new step to make during that first weight transfer.
      const lift = f.landing === 'run' && f.modeTime < 0.18 ? 0.1 : 0.035;
      if (gap > lift) this.lifted[side] = true;
      if (gap > 0.015 || !this.lifted[side]) continue;
      this.lifted[side] = false;
      const gain = (0.45 + 0.55 * Math.min(1, speed / f.sprintSpeed)) * (1 - 0.65 * f.crouch);
      this.sound.play('step', gain, { rate: 0.95 + Math.min(0.12, speed * 0.015) });
    }
  }
}
