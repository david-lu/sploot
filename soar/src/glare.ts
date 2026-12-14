/**
 * soar: what looking at the sun does. The sun's in the sky (sky.ts); this is its glare in the eye, or the lens:
 * laid over the picture, a bloom round where the sun is that swells as she looks nearer it, the whole picture
 * washed out toward white when she looks straight into it, and a few faint ghosts of it strung across the picture
 * through its middle. All of it goes as the sun does behind a building, and thins behind cloud.
 *
 * Over the picture, not in it: a few elements with gradients, blended in as light is (added, never darkening), so
 * the game's own drawing is left alone.
 */
import * as THREE from 'three';
import type { Vec3, World } from './world';

const GHOSTS: { along: number; size: number; colour: string; strength: number }[] = [
  { along: 0.55, size: 0.05, colour: '255, 214, 160', strength: 0.22 },
  { along: 1.0, size: 0.11, colour: '170, 215, 255', strength: 0.12 },
  { along: 1.45, size: 0.035, colour: '255, 190, 210', strength: 0.2 },
  { along: 1.9, size: 0.2, colour: '200, 235, 255', strength: 0.07 },
];

export class SunGlare {
  /** On or off (the options). */
  on = true;
  /** The painted disc's sRGB hex swatch. The lens ghosts keep their own colours. */
  colour = '#fffcf0';
  /** How strong each part of it is (1: as made): the bloom round the sun, the wash over the whole picture, the ghosts. */
  strength = { bloom: 1, wash: 1, ghosts: 1 };
  private bloom = document.createElement('div');
  private ghosts = GHOSTS.map(() => document.createElement('div'));
  /** How much of the sun gets through to her (0-1), eased. */
  private seen = 0;
  private v = new THREE.Vector3();
  private forward = new THREE.Vector3();

  constructor(into: HTMLElement, private world: World) {
    const layer = document.createElement('div');
    layer.id = 'glare';
    Object.assign(layer.style, { position: 'absolute', inset: '0', overflow: 'hidden', pointerEvents: 'none' });
    for (const e of [this.bloom, ...this.ghosts]) {
      Object.assign(e.style, { position: 'absolute', mixBlendMode: 'screen', pointerEvents: 'none', opacity: '0' });
      layer.append(e);
    }
    Object.assign(this.bloom.style, { inset: '0' });
    for (const g of this.ghosts) g.style.borderRadius = '50%';
    into.append(layer);
  }

  /** How much of the sun reaches a point from a direction: none behind a building, less through cloud. */
  private reaches(eye: THREE.Vector3, dir: THREE.Vector3): number {
    const a: Vec3 = [eye.x, eye.y, eye.z], w = this.world;
    // (The walls near her, as they are; further off, the buildings' boxes.)
    const near = 300;
    if (w.solid?.blocked(a, [eye.x + dir.x * near, eye.y + dir.y * near, eye.z + dir.z * near])) return 0;
    const through = (min: Vec3, max: Vec3): [number, number] | null => {
      let t0 = 0, t1 = Infinity;
      const d = [dir.x, dir.y, dir.z];
      for (let c = 0; c < 3; c++) {
        if (Math.abs(d[c]) < 1e-9) { if (a[c] < min[c] || a[c] > max[c]) return null; continue; }
        const u = (min[c] - a[c]) / d[c], v = (max[c] - a[c]) / d[c];
        t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
        if (t0 > t1) return null;
      }
      return [t0, t1];
    };
    for (const b of w.blocks) { const t = through(b.min, b.max); if (t && (!w.solid || t[1] > near)) return 0; }
    // (Cloud: by how much of it the line passes through. A cloud fills about half its box.)
    let cloud = 0;
    for (const c of w.clouds) { const t = through(c.min, c.max); if (t) cloud += (t[1] - t[0]) * 0.5; }
    return Math.exp(-cloud / 70);
  }

  /** Each frame: where the sun is in the picture, how much of it she sees, and the glare that makes. */
  update(camera: THREE.PerspectiveCamera, sun: THREE.Vector3, dt: number) {
    const dir = this.v.copy(sun).normalize();
    camera.getWorldDirection(this.forward);
    const facing = this.forward.dot(dir);
    const reaches = this.on && facing > 0.05 ? this.reaches(camera.position, dir) : 0;
    this.seen += (reaches - this.seen) * (1 - Math.exp(-dt * 9));
    if (this.seen < 0.004) { if (this.bloom.style.opacity !== '0') for (const e of [this.bloom, ...this.ghosts]) e.style.opacity = '0'; return; }
    // (Where it is in the picture, 0-1 across and down; it can be off the edge and still glare in.)
    const p = dir.clone().multiplyScalar(1000).add(camera.position).project(camera);
    const x = (p.x * 0.5 + 0.5) * 100, y = (1 - (p.y * 0.5 + 0.5)) * 100;
    const smooth = (lo: number, hi: number, v: number) => { const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
    // Keep the bright core local to the sun, even looking straight at it.
    const toward = smooth(0.45, 0.995, facing), into = smooth(0.86, 0.999, facing), s = this.seen;
    const k = this.strength, cap = (v: number) => Math.min(1, v);
    const core = cap((0.4 + 0.3 * toward) * s * k.bloom), wide = cap((0.07 + 0.2 * into) * s * k.bloom), wash = cap(0.16 * into * s * k.wash);
    const reach = 10 + 28 * toward;
    this.bloom.style.opacity = '1';
    const tint = (opacity: number) => this.colour + Math.round(opacity * 255).toString(16).padStart(2, '0');
    this.bloom.style.background = `radial-gradient(circle at ${x.toFixed(2)}% ${y.toFixed(2)}%, ${tint(core)} 0, ${tint(core * 0.7)} ${(reach * 0.12).toFixed(1)}%, ${tint(wide)} ${(reach * 0.45).toFixed(1)}%, ${tint(wash)} ${(reach * 1.6).toFixed(1)}%)`;
    // The ghosts: on the line from the sun through the middle of the picture, clearest when it's well in view.
    const inView = smooth(1.25, 0.6, Math.max(Math.abs(p.x), Math.abs(p.y))) * s;
    this.ghosts.forEach((g, i) => {
      const k = GHOSTS[i];
      const size = k.size * 100;
      Object.assign(g.style, {
        left: `calc(${(x + (50 - x) * (1 + k.along)).toFixed(2)}% - ${(size / 2).toFixed(2)}vmin)`, top: `calc(${(y + (50 - y) * (1 + k.along)).toFixed(2)}% - ${(size / 2).toFixed(2)}vmin)`,
        width: `${size.toFixed(2)}vmin`, height: `${size.toFixed(2)}vmin`,
        background: `radial-gradient(circle, rgba(${k.colour}, 0) 35%, rgba(${k.colour}, ${k.strength}) 72%, rgba(${k.colour}, 0) 100%)`,
        opacity: Math.min(1, inView * this.strength.ghosts).toFixed(3),
      });
    });
  }
}
