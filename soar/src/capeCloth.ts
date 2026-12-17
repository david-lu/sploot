import { MathUtils, Quaternion, Vector3 } from 'three';
import type { Flyer } from './flight';

const H = 1 / 120;

// Four spans per guide interval let a wave travel from the yoke to the hem.
const SPANS = 16, YOKE = SPANS / 4;

/** A smooth path from the neckline, over the shoulder, to the hem. */
export function sample(path: Vector3[], t: number, out: Vector3) {
  const end = path.length - 1, u = end * t;
  const k = Math.min(end - 1, Math.floor(u)), a = u - k, b = 1 - a;
  return out.set(0, 0, 0)
    .addScaledVector(path[Math.max(0, k - 1)], -0.5 * a * b * b)
    .addScaledVector(path[k], b * (1 + a * (1 - 1.5 * a)))
    .addScaledVector(path[k + 1], a * (1 + b * (1 - 1.5 * b)))
    .addScaledVector(path[Math.min(end, k + 2)], -0.5 * b * a * a);
}

class Knot {
  readonly pos = new Vector3();
  readonly prev = new Vector3();
  readonly guide = new Vector3();

  constructor(readonly column: number, readonly row: number, readonly drop: number, readonly weight: number) {}
}

interface Link {
  a: Knot;
  b: Knot;
  length: number;
  // Stiffness and mass shares are fixed for the life of the cloth.
  pullA: number;
  pullB: number;
}

/**
 * Simulate the control points of the back panel. The splines that draw the
 * shawl carry their motion through to the pleats and the embroidered edge.
 * The yoke and the columns running down each arm have zero inverse mass.
 */
export class CapeCloth {
  private readonly folds: Vector3[][] = [];
  private readonly knots: Knot[] = [];
  private readonly links: Link[] = [];
  private readonly lastOrientation = new Quaternion();
  private readonly lastVelocity = new Vector3();
  private remainder = 0;

  constructor(private readonly first: number, private readonly last: number) {
    const width = last - first + 1;
    for (let col = first; col <= last; col++) {
      this.folds[col] = Array.from({ length: SPANS + 1 }, () => new Vector3());
    }
    for (let row = YOKE; row <= SPANS; row++) for (let col = first; col <= last; col++) {
      const loose = MathUtils.smoothstep(Math.min(col - first, last - col), 0, 3);
      const drop = (row - YOKE) / (SPANS - YOKE);
      const a = new Knot(col, row, drop, loose * drop ** 1.2);
      const link = (offset: number, stiffness: number) => {
        const b = this.knots[this.knots.length - offset];
        const total = a.weight + b.weight;
        if (total > 0) this.links.push({
          a, b, length: 0, pullA: stiffness * a.weight / total, pullB: stiffness * b.weight / total,
        });
      };
      if (col > first) link(1, 0.38);
      // Gentle bending resistance keeps the long folds from kinking.
      if (col > first + 1) link(2, 0.085);
      if (row > YOKE + 1) link(2 * width, 0.12);
      if (row > YOKE) {
        link(width, 0.95);
        // Diagonals resist shearing while still allowing folds.
        if (col > first) link(width + 1, 0.055);
        if (col < last) link(width - 1, 0.055);
      }
      this.knots.push(a);
    }
  }

  step(rails: Vector3[][], inv: Quaternion, f: Pick<Flyer, 'vel' | 'lift'>,
    deploy: number, spread: number, buffet: number, time: number, dt: number, reset: boolean,
    contact?: (p: Vector3) => void, shelter = 0) {
    // Tucking the deployed wing narrows it without making it hang loose.
    const slack = 1 - deploy;
    for (let col = 0; col < rails.length; col++) {
      if (col < this.first || col > this.last) this.folds[col] = rails[col];
      else for (let i = 0; i <= SPANS; i++) sample(rails[col], i / SPANS, this.folds[col][i]);
    }
    const turn = inv.clone().multiply(this.lastOrientation);
    this.lastOrientation.copy(inv).invert();
    const delta = new Vector3();
    for (const k of this.knots) {
      const target = this.folds[k.column][k.row];
      if (reset || !k.weight) {
        k.pos.copy(target);
        k.prev.copy(target);
      } else {
        // Keep inertia through a turn, but carry more of the fabric with
        // the arms as the wing tightens. Move both Verlet samples together.
        const inertia = k.weight * (1 + 0.65 * (1 - k.weight) * slack);
        delta.subVectors(target, k.guide.applyQuaternion(turn))
          .multiplyScalar(1 - inertia * (0.96 - 0.81 * spread));
        k.pos.applyQuaternion(turn).add(delta);
        k.prev.applyQuaternion(turn).add(delta);
      }
      // Carry both Verlet samples out of the hide together. Moving only
      // the current sample would bounce the hem up as she takes her seat.
      if (contact && k.weight) {
        contact(k.pos);
        contact(k.prev);
      }
      k.guide.copy(target);
    }
    if (reset) {
      this.lastVelocity.set(...f.vel);
      this.remainder = 0;
      return this.folds;
    }
    // Rest lengths change when she deploys or gathers the suit.
    for (const l of this.links) l.length = l.a.guide.distanceTo(l.b.guide);

    const air = new Vector3(-f.vel[0], f.lift - f.vel[1], -f.vel[2]).applyQuaternion(inv);
    const speed = air.length();
    const force = new Vector3(0, -9.81, 0).applyQuaternion(inv);
    // Rising air rolls out behind the loose hem. The open wing carries
    // most of the airstream along its length, with pressure on its underside.
    air.clampLength(0, 12);
    air.z = Math.min(air.z, 0) - 0.65 * Math.max(air.y, 0);
    air.y *= 0.3;
    force.addScaledVector(air, (3.6 - 1.2 * slack) * (1 - spread));
    force.z -= spread * Math.min(17, speed * 0.7);
    const breeze = Math.min(1, speed / 6);
    const crosswind = (15 - 7 * breeze) * slack * (1 - 0.65 * shelter);
    const gust = 2.4 + 9 * breeze + 8 * buffet;
    const drag = Math.exp(-(4.1 + 6.9 * spread + 3 * shelter) * H);
    const tension = 14 + 188 * spread + 24 * shelter;
    // A change of speed gives the cloth a single impulse in the chest frame.
    const impulse = delta.set(...f.vel).sub(this.lastVelocity).negate().applyQuaternion(inv).clampLength(0, 4);
    for (const k of this.knots) k.prev.addScaledVector(impulse, -H * k.weight * (0.55 - 0.4 * spread));
    this.lastVelocity.set(...f.vel);

    // Fixed steps keep the damping and the link constraints independent
    // of rendering speed. Bound the work after a pause.
    this.remainder += Math.min(dt, 0.05);
    while (this.remainder >= H) {
      this.remainder -= H;
      const t = time - this.remainder;
      // Push the whole hanging panel to one side before the wind turns.
      // The short folds by the arms respond less than the long centre.
      const drift = crosswind * Math.sin(1.9 * t + 0.65 * Math.sin(0.86 * t));
      for (const k of this.knots) {
        if (!k.weight) continue;
        delta.subVectors(k.pos, k.prev).multiplyScalar(drag);
        k.prev.copy(k.pos);
        delta.addScaledVector(force, k.weight * H * H);
        // Faster ripples travel down the folds, reaching the long centre last.
        const side = k.column - (this.first + this.last) / 2;
        const phase = t - k.drop * (0.68 - 0.42 * breeze) * (1 - 0.07 * Math.abs(side));
        const wind = MathUtils.lerp(t, phase, deploy);
        const sway = Math.sin(3.5 * wind + 0.18 * side) + 0.45 * Math.sin(5.7 * phase - 0.25 * side);
        const ripple = Math.sin(9 * phase + 0.76 * side) + 0.55 * Math.sin(14 * phase - 0.94 * side);
        delta.x += (drift + (2.7 + 4 * breeze) * sway * (1 - spread)) * k.weight * H * H;
        delta.z += (gust * ripple - 1.2 * (1 - spread)) * k.weight * H * H;
        k.pos.lerp(k.guide, tension * H * H).add(delta);
      }
      for (let pass = 0; pass < 3; pass++) this.constrain(spread, slack, delta, contact);
    }
    for (const k of this.knots) this.folds[k.column][k.row].copy(k.pos);
    return this.folds;
  }

  private constrain(spread: number, slack: number, delta: Vector3, contact?: (p: Vector3) => void) {
    const gather = 0.18 + 0.82 * spread, shear = 1 - 0.7 * slack;
    for (const { a, b, length, pullA, pullB } of this.links) {
      delta.subVectors(b.pos, a.pos);
      const distance = delta.length();
      if (distance < 1e-6) continue;
      // The loose weave can gather across the back and shear diagonally
      // while the long threads still hold the length of each fold.
      let resistance = 1;
      if (a.row === b.row) {
        if (distance < length) resistance = gather;
      } else if (a.column !== b.column) resistance = shear;
      const scale = (1 - length / distance) * resistance;
      a.pos.addScaledVector(delta, scale * pullA);
      b.pos.addScaledVector(delta, -scale * pullB);
    }
    // Follow the back and the raised heel immediately. The final
    // surface also clears the limb capsules between these knots.
    for (const k of this.knots) {
      if (!k.weight) continue;
      const travel = k.weight * (k.weight + 0.2 * (1 - k.weight) * slack);
      const limit = travel * (0.62 - 0.52 * spread);
      const d2 = delta.subVectors(k.pos, k.guide).lengthSq();
      if (d2 > limit * limit) delta.multiplyScalar(limit / Math.sqrt(d2));
      delta.z = Math.min(delta.z, (0.025 + 0.04 * slack) * travel);
      k.pos.copy(k.guide).add(delta);
      contact?.(k.pos);
    }
  }
}
