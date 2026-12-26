import * as THREE from 'three';
import { CELL, leapAt } from './nav';
import type { Gunners } from './npcs';
import type { Spiders } from './spider';
import type { Vec3 } from './world';

/**
 * Where the soldiers can walk near the player, the hops between those places, and the routes in use. And the spider
 * tanks' maps of their buildings' faces: walks along a face, crossings over a fold, and their routes.
 */
export class NavDebug extends THREE.Group {
  private readonly cells = this.lines(new THREE.Color(0.02, 1.1, 0.5), 'Walkable cells');
  private readonly leaps = this.lines(new THREE.Color(1.6, 0.6, 0.02), 'Leaps');
  private readonly routes = this.lines(new THREE.Color(1.6, 0.05, 1.2), 'Routes');
  private readonly faces = this.lines(new THREE.Color(0.1, 0.7, 1.6), 'Spider tank walks');
  private readonly folds = this.lines(new THREE.Color(1.6, 1.4, 0.1), 'Spider tank crossings');
  private readonly climbs = this.lines(new THREE.Color(1.6, 0.05, 0.1), 'Spider tank routes');
  private mapped = 0;
  private seen = -1;
  private at: Vec3 = [Infinity, 0, 0];
  private elapsed = 0;
  /** How far out the cells are drawn, m. */
  reach = 48;

  constructor() {
    super();
    this.name = 'Navigation';
  }

  private lines(color: THREE.Color, name: string) {
    const lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false }));
    lines.name = name;
    lines.frustumCulled = false;
    // Lift the lines toward the eye so they clear the floor they lie on.
    lines.material.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        mvPosition.xyz *= 1.0 - min(0.04, 4.0 / max(0.01, -mvPosition.z));
        gl_Position = projectionMatrix * mvPosition;
      `);
    };
    this.add(lines);
    return lines;
  }

  private fill(lines: THREE.LineSegments, points: number[]) {
    let position = lines.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!position || position.array.length < points.length) {
      lines.geometry.dispose();
      lines.geometry = new THREE.BufferGeometry();
      position = new THREE.BufferAttribute(new Float32Array(3 * THREE.MathUtils.ceilPowerOfTwo(Math.max(1, points.length / 3))), 3).setUsage(THREE.DynamicDrawUsage);
      lines.geometry.setAttribute('position', position);
    }
    (position.array as Float32Array).set(points);
    position.needsUpdate = true;
    lines.geometry.setDrawRange(0, points.length / 3);
  }

  update(npcs: Gunners, at: Vec3, dt: number, spiders?: Spiders) {
    if (spiders) {
      // (Their maps change only when one is made, but routes every step.)
      const lines = spiders.mapLines(at, this.reach * 2);
      this.fill(this.climbs, lines.routes);
      if ((this.mapped -= dt) <= 0) { this.mapped = 0.5; this.fill(this.faces, lines.links); this.fill(this.folds, lines.folds); }
    }
    const nav = npcs.nav;
    if (!nav) return;
    const points: number[] = [];
    // Routes change every step. The grid only when it's sampled further or she's moved on.
    for (const g of npcs.awake) {
      const path = g.path;
      if (!path || g.down) continue;
      let from: Vec3 = g.pos;
      for (let i = path.at; i < path.route.steps.length; i++) {
        const step = path.route.steps[i];
        if (step.leap) arc(points, step.leap, 0.12);
        else points.push(from[0], from[1] + 0.12, from[2], step.pos[0], step.pos[1] + 0.12, step.pos[2]);
        from = step.pos;
      }
    }
    this.fill(this.routes, points);
    // The grid is sampled only where a soldier has needed it, which would show a few scattered tiles.
    // While it's on show, sample everything in view so the picture is of where they can go.
    const r = this.reach;
    nav.request([at[0] - r, at[1] - 20, at[2] - r], [at[0] + r, at[1] + 12, at[2] + r]);
    if (dt > 0) nav.work(48);
    this.elapsed += dt;
    const moved = Math.hypot(at[0] - this.at[0], at[1] - this.at[1], at[2] - this.at[2]);
    if ((nav.revision === this.seen && moved < 4) || this.elapsed < 0.25) return;
    this.seen = nav.revision; this.at = [...at]; this.elapsed = 0;
    points.length = 0;
    const h = CELL * 0.3;
    for (const [x, y, z] of nav.cellsNear(at, this.reach)) {
      if (Math.hypot(x - at[0], z - at[2]) > this.reach || Math.abs(y - at[1]) > this.reach) continue;
      points.push(x - h, y + 0.05, z, x + h, y + 0.05, z, x, y + 0.05, z - h, x, y + 0.05, z + h);
    }
    this.fill(this.cells, points);
    points.length = 0;
    for (const leap of nav.leapsNear(at, this.reach)) arc(points, leap, 0.06);
    this.fill(this.leaps, points);
  }
}

function arc(points: number[], leap: Parameters<typeof leapAt>[0], lift: number) {
  const n = 8;
  let a = leapAt(leap, 0);
  for (let k = 1; k <= n; k++) {
    const b = leapAt(leap, leap.time * k / n);
    points.push(a[0], a[1] + lift, a[2], b[0], b[1] + lift, b[2]);
    a = b;
  }
}
