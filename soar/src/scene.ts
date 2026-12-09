/**
 * The world drawn as plainly as can be: a checked ground, blocks of rock,
 * clouds of white blocks, and each updraft a hatched see-through corkscrew
 * (with a fainter wall at its soft edge), the air's own paths winding up
 * inside it as coloured streamlines (redder where it rises harder), arrows
 * riding them.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type Updraft, type World, random, updraftAir, updraftCentre } from './world';

export const SKY = 0x9cc8ea;

export class WorldView {
  readonly group = new THREE.Group();
  /** Textures that flow: the hatching and the streamlines' dashes (per second, in repeats). */
  private flows: { tex: THREE.Texture; along: number; round: number }[] = [];
  private strands: { u: Updraft; pts: THREE.Vector3[]; lengths: number[]; cols: number[] }[] = [];
  private arrows!: THREE.InstancedMesh;
  private arrowSlots: { strand: number; at: number }[] = [];
  private time = 0;
  private beacons!: THREE.InstancedMesh;
  private beaconOf: number[] = [];
  private landedShown = 0;

  constructor(readonly world: World) {
    this.addGround();
    this.addBlocks();
    this.addClouds();
    this.addUpdrafts();
  }

  private addGround() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    g.fillStyle = '#7fae5d'; g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#74a454'; g.fillRect(0, 0, 32, 32); g.fillRect(32, 32, 32, 32);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.NearestFilter;
    tex.anisotropy = 8;
    tex.colorSpace = THREE.SRGBColorSpace;
    const tile = 100; // one light and one dark square every 50 m
    tex.repeat.set(this.world.size / tile, this.world.size / tile);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(this.world.size, this.world.size), new THREE.MeshLambertMaterial({ map: tex }));
    ground.rotation.x = -Math.PI / 2;
    this.group.add(ground);
  }

  private addBlocks() {
    const blocks = this.world.blocks;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), blocks.length);
    const rnd = random(3);
    const m = new THREE.Matrix4(), col = new THREE.Color();
    blocks.forEach((b, i) => {
      const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
      m.makeScale(sx, sy, sz).setPosition((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
      mesh.setMatrixAt(i, m);
      if (b.kind === 'tower') col.set(0x5a6070);
      else if (b.kind === 'platform') col.set(0x3d8f9a);
      else col.setHSL(0.07 + rnd() * 0.04, 0.18 + rnd() * 0.12, 0.42 + rnd() * 0.14);
      mesh.setColorAt(i, col);
    });
    this.group.add(mesh);
    this.addPlatformMarks();
  }

  /** Each sky platform: a yellow border on top, and a beacon over it (green once you've landed there). */
  private addPlatformMarks() {
    const plats = this.world.blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.kind === 'platform');
    const edges = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffd23a, emissive: 0x332200 }), plats.length * 4);
    const m = new THREE.Matrix4();
    plats.forEach(({ b }, k) => {
      const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2, w = b.max[0] - b.min[0], y = b.max[1] + 0.05;
      const t = 1.2;
      edges.setMatrixAt(k * 4, m.makeScale(w, 0.1, t).setPosition(cx, y, b.min[2] + t / 2));
      edges.setMatrixAt(k * 4 + 1, m.makeScale(w, 0.1, t).setPosition(cx, y, b.max[2] - t / 2));
      edges.setMatrixAt(k * 4 + 2, m.makeScale(t, 0.1, w).setPosition(b.min[0] + t / 2, y, cz));
      edges.setMatrixAt(k * 4 + 3, m.makeScale(t, 0.1, w).setPosition(b.max[0] - t / 2, y, cz));
    });
    this.group.add(edges);
    const beam = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).translate(0, 0.5, 0);
    this.beacons = new THREE.InstancedMesh(beam, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }), plats.length);
    plats.forEach(({ b, i }, k) => {
      this.beaconOf.push(i);
      const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
      this.beacons.setMatrixAt(k, m.makeScale(1.6, 140, 1.6).setPosition(cx, b.max[1], cz));
      this.beacons.setColorAt(k, new THREE.Color(0xffd23a));
    });
    this.beacons.renderOrder = 2;
    this.group.add(this.beacons);
  }

  /** The beacons over platforms landed on, green. */
  markLanded(landed: Set<number>) {
    if (landed.size === this.landedShown) return;
    this.landedShown = landed.size;
    this.beaconOf.forEach((i, k) => this.beacons.setColorAt(k, new THREE.Color(landed.has(i) ? 0x5be37a : 0xffd23a)));
    this.beacons.instanceColor!.needsUpdate = true;
  }

  private addClouds() {
    const clouds = this.world.clouds;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xb8c4d0 }), clouds.length);
    const m = new THREE.Matrix4();
    clouds.forEach((b, i) => {
      m.makeScale(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]).setPosition((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
      mesh.setMatrixAt(i, m);
    });
    this.group.add(mesh);
  }

  private addUpdrafts() {
    // The hatching (diagonal stripes on clear), and the streamlines' dashes.
    const stripes = (draw: (g: CanvasRenderingContext2D) => void) => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      draw(c.getContext('2d')!);
      const t = new THREE.CanvasTexture(c);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      return t;
    };
    const hatch = stripes((g) => {
      g.strokeStyle = '#fff8d0';
      g.lineWidth = 7;
      for (let k = -1; k <= 1; k++) { g.beginPath(); g.moveTo(k * 64 - 8, 72); g.lineTo(k * 64 + 72, -8); g.stroke(); }
    });
    const dash = stripes((g) => {
      // (Along u: a dash with a soft tail, then a gap.)
      const grad = g.createLinearGradient(0, 0, 64, 0);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(0.55, 'rgba(255,255,255,1)');
      grad.addColorStop(0.7, 'rgba(255,255,255,1)');
      grad.addColorStop(0.71, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
    });

    const rnd = random(11);
    for (const u of this.world.updrafts) {
      // Its middle, a corkscrew up from the ground.
      const step = 20;
      const spine: THREE.Vector3[] = [];
      for (let y = 0; y <= u.height + 1e-6; y += Math.min(step, u.height - y || step)) {
        const [cx, cz] = updraftCentre(u, y);
        spine.push(new THREE.Vector3(cx, y, cz));
        if (y >= u.height) break;
      }
      const curve = new THREE.CatmullRomCurve3(spine);
      const along = u.height, round = 2 * Math.PI * u.radius;

      // Its wall (hatched, the hatching drifting round with the swirl and up), and its soft edge, fainter, at 1.6 radii.
      const cell = 16;
      for (const [r, opacity] of [[u.radius, 0.26], [u.radius * 1.6, 0.07]] as const) {
        const tex = hatch.clone();
        tex.repeat.set(Math.round(along / cell), Math.round((round * r) / u.radius / cell));
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false });
        const wall = new THREE.Mesh(new THREE.TubeGeometry(curve, spine.length, r, 32, false), mat);
        wall.renderOrder = 1;
        this.group.add(wall);
        this.flows.push({ tex, along: (u.strength * 0.12) / cell, round: (-u.swirl * 0.5) / cell });
      }

      // Streamlines: the air's own paths up it, traced through its wind,
      // round its corkscrewing middle; coloured by how hard the air rises
      // there (pale where it's weak, through yellow, to red where it's
      // strongest), dashes flowing up them.
      const strands = u.kind === 'twister' ? 8 : 6;
      const geos: THREE.BufferGeometry[] = [];
      for (let k = 0; k < strands; k++) {
        const rho = u.radius * (u.profile === 'ring' ? 0.45 + 0.35 * rnd() : 0.2 + 0.75 * rnd());
        let theta = (k / strands) * Math.PI * 2 + rnd() * 0.5;
        const pts: THREE.Vector3[] = [], cols: number[] = [];
        for (let y = 2; y <= u.height - 4; y += 12) {
          const [cx, cz] = updraftCentre(u, y);
          const p = new THREE.Vector3(cx + rho * Math.cos(theta), y, cz + rho * Math.sin(theta));
          const air = updraftAir(u, p.x, y, p.z);
          const w = air ? air.v[1] : 0, vt = air ? air.swirl : 0;
          pts.push(p);
          const share = Math.min(1, w / (u.strength * 0.95));
          cols.push(...heat(share));
          // Round by the swirl over the time the air takes to rise to the next point.
          theta += (vt / rho) * (12 / Math.max(w, 6));
        }
        if (pts.length < 4) continue;
        const path = new THREE.CatmullRomCurve3(pts);
        const radial = 5;
        const geo = new THREE.TubeGeometry(path, pts.length - 1, u.kind === 'twister' ? 1.6 : 1.3, radial, false);
        // (Each ring of the tube coloured as its point.)
        const colors = new Float32Array(geo.getAttribute('position').count * 3);
        for (let i = 0; i < pts.length; i++) for (let j = 0; j <= radial; j++) colors.set(cols.slice(i * 3, i * 3 + 3), (i * (radial + 1) + j) * 3);
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        // (u along the tube in metres over the dash length, so dashes are the same size on every strand.)
        const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
        const len = path.getLength();
        for (let i = 0; i < uv.count; i++) uv.setX(i, (uv.getX(i) * len) / 40);
        geos.push(geo);
        // Its points and lengths along it, for the arrows riding it.
        const lengths = [0];
        for (let i = 1; i < pts.length; i++) lengths.push(lengths[i - 1] + pts[i].distanceTo(pts[i - 1]));
        this.strands.push({ u, pts, lengths, cols });
      }
      const tex = dash.clone();
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true, alphaMap: tex, transparent: true, opacity: 0.95, depthWrite: false });
      const lines = new THREE.Mesh(mergeGeometries(geos)!, mat);
      lines.renderOrder = 2;
      this.group.add(lines);
      this.flows.push({ tex, along: -(u.strength * 0.3) / 40, round: 0 });

      // A ring on the ground where it starts.
      const ring = new THREE.Mesh(new THREE.RingGeometry(u.radius * 0.97, u.radius, 64), new THREE.MeshBasicMaterial({ color: 0xfff2a8, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      const [bx, bz] = updraftCentre(u, 0);
      ring.position.set(bx, 0.2, bz);
      this.group.add(ring);
    }

    // Arrows riding the streamlines: a shaft and a head, 1 long, pointing along +y.
    const shaft = new THREE.CylinderGeometry(0.06, 0.06, 0.6, 8).translate(0, 0.3, 0);
    const head = new THREE.ConeGeometry(0.2, 0.4, 12).translate(0, 0.8, 0);
    const arrow = mergeGeometries([shaft, head])!;
    this.strands.forEach((st, i) => {
      const n = Math.max(2, Math.round(st.lengths[st.lengths.length - 1] / 160));
      for (let k = 0; k < n; k++) this.arrowSlots.push({ strand: i, at: (k + rnd() * 0.5) / n });
    });
    this.arrows = new THREE.InstancedMesh(arrow, new THREE.MeshBasicMaterial({ color: 0xffffff }), this.arrowSlots.length);
    this.arrows.frustumCulled = false;
    this.group.add(this.arrows);
    this.update(0);
  }

  update(dt: number) {
    this.time += dt;
    for (const f of this.flows) { f.tex.offset.x = this.time * f.along; f.tex.offset.y = this.time * f.round; }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), col = new THREE.Color();
    const scale = new THREE.Vector3(), pos = new THREE.Vector3();
    this.arrowSlots.forEach((a, i) => {
      const st = this.strands[a.strand], L = st.lengths[st.lengths.length - 1];
      // Riding at a third of how fast the air rises, round the loop of the strand.
      a.at = (a.at + (dt * st.u.strength * 0.3) / L) % 1;
      const s = a.at * L;
      let k = 1;
      while (k < st.lengths.length - 1 && st.lengths[k] < s) k++;
      const f = (s - st.lengths[k - 1]) / Math.max(st.lengths[k] - st.lengths[k - 1], 1e-6);
      pos.copy(st.pts[k - 1]).lerp(st.pts[k], f);
      dir.subVectors(st.pts[k], st.pts[k - 1]).normalize();
      q.setFromUnitVectors(up, dir);
      // Growing in at the bottom and shrinking out at the top.
      const size = Math.min(24, st.u.radius * 0.18) * Math.max(0, Math.min(1, s / 40, (L - s) / 60));
      m.compose(pos, q, scale.set(size, size, size));
      this.arrows.setMatrixAt(i, m);
      this.arrows.setColorAt(i, col.setRGB(st.cols[k * 3], st.cols[k * 3 + 1], st.cols[k * 3 + 2]));
    });
    this.arrows.instanceMatrix.needsUpdate = true;
    if (this.arrows.instanceColor) this.arrows.instanceColor.needsUpdate = true;
  }
}

/** How hard the air rises (0-1) as a colour: pale where it's weak, through yellow, to red where it's strongest. */
function heat(share: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, share));
  if (t < 0.5) { const k = t / 0.5; return [1, 0.97 - 0.12 * k, 0.8 - 0.6 * k]; }
  const k = (t - 0.5) / 0.5;
  return [1, 0.85 - 0.6 * k, 0.2 - 0.12 * k];
}
