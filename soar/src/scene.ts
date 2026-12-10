/**
 * The world drawn as plainly as can be: a checked ground, blocks of rock,
 * and each updraft its lines: the air's paths
 * winding up it, the only places its air moves, inside a faint hatched
 * outline (shown only with the options' Updraft outline switch). The lines are drawn as wisps of cloud streaming up them (denser
 * where the air rises harder), or, with the options' Flow arrows switch, as
 * they were: orange tubes (redder where it rises harder) with arrows riding them.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type Updraft, type World, lineWidth, random, sampleLine, updraftCentre } from './world';

// The palette, from one light (visdev 101): a warm sun, cool shadows lit by the sky, and the air between, which
// everything fades into with distance, the same colour as the sky at the horizon (so far things sink into it rather
// than standing out against it). Chroma goes down with distance; the richest colour in the picture is hers.
/** The sky overhead (deeper, cooler). */
export const SKY = 0x7fb0e8;
/** The air at the horizon, and what the distance fades to (paler, greyer, a touch warm). */
export const HAZE = 0xd6e0e8;
/** The sun's light: warm. The one key light, on the world, her and the clouds alike. */
export const SUN = 0xfff0dc;
/** The sky's light in the shade: cool, so shadows turn blue against the warm light. */
export const SKY_FILL = 0x9bb8e0;

export class WorldView {
  readonly group = new THREE.Group();
  /** Textures that flow: the hatching and the streamlines' dashes (per second, in repeats). */
  private flows: { tex: THREE.Texture; along: number; round: number }[] = [];
  private strands: { u: Updraft; pts: THREE.Vector3[]; lengths: number[]; cols: number[]; heat: number[] }[] = [];
  /** The lines as orange tubes (with the arrows): shown only with the Flow arrows switch on. */
  private flowLines: THREE.Object3D[] = [];
  /** Each updraft's hatched outline (its wall, and its ring on the ground): shown only with the Updraft outline switch on. */
  private outlines: THREE.Object3D[] = [];
  private showArrows = false;
  /** The lines as wisps of cloud, one mesh an updraft (all sharing one material). */
  private wisps: { u: Updraft; mesh: THREE.Mesh }[] = [];
  private wispMat = wispMaterial();
  private arrows!: THREE.InstancedMesh;
  private arrowsOf: { u: Updraft; from: number; to: number }[] = [];
  private arrowSlots: { strand: number; at: number }[] = [];
  private time = 0;
  /** The world's blocks as plain boxes (hidden once the buildings are drawn in their place: city.ts). */
  blocks!: THREE.InstancedMesh;
  private beacons!: THREE.InstancedMesh;
  private beaconOf: number[] = [];
  private landedShown = 0;

  constructor(readonly world: World) {
    if (world.bottom === undefined) this.addGround(); else this.addCloudSea(world.bottom);
    this.addBlocks();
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

  /** No ground: under the clouds that lie over the bottom of the world, a white floor of it, so no gap shows the drop. */
  private addCloudSea(bottom: number) {
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(this.world.size * 12, this.world.size * 12), new THREE.MeshLambertMaterial({ color: 0xffffff }));
    sea.rotation.x = -Math.PI / 2;
    sea.position.y = bottom - 30;
    this.group.add(sea);
  }

  private addBlocks() {
    const blocks = this.world.blocks;
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), blocks.length);
    this.blocks = mesh;
    // (The buildings: the only things that cast the sun's shadows.)
    mesh.castShadow = mesh.receiveShadow = true;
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
    edges.castShadow = edges.receiveShadow = true;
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

  /** The updrafts' lines drawn as orange tubes with arrows riding them (on), or as wisps of cloud (off). */
  setArrows(on: boolean) {
    this.showArrows = on;
    for (const o of this.flowLines) o.visible = on;
    this.arrows.visible = on;
    for (const { mesh } of this.wisps) mesh.visible = !on;
  }

  /** The wisps' colours: the clouds' sunlit and shaded colours (the options' Clouds section). */
  setWispColours(sun: THREE.ColorRepresentation, shade: THREE.ColorRepresentation) {
    this.wispMat.uniforms.uSun.value.set(sun);
    this.wispMat.uniforms.uShade.value.set(shade);
  }

  /** Each updraft's hatched outline, shown (on) or not. */
  setOutlines(on: boolean) { for (const o of this.outlines) o.visible = on; }

  /** Which way the sun is (for the light on the wisps). */
  setWispSun(dir: THREE.Vector3) { this.wispMat.uniforms.uSunDir.value.copy(dir).normalize(); }

  /** How far off (m) the wisps are drawn: they fade out over the last part of it. */
  setWispRange(m: number) { this.wispMat.uniforms.uRange.value = m; }

  /** The beacons over platforms landed on, green. */
  markLanded(landed: Set<number>) {
    if (landed.size === this.landedShown) return;
    this.landedShown = landed.size;
    this.beaconOf.forEach((i, k) => this.beacons.setColorAt(k, new THREE.Color(landed.has(i) ? 0x5be37a : 0xffd23a)));
    this.beacons.instanceColor!.needsUpdate = true;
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

      // Drawn in more or less detail by how far off it is (three.js's LOD,
      // about its middle): most updrafts are far away at any moment, and
      // from there a coarse one looks the same.
      const [mx, mz] = updraftCentre(u, u.height / 2), origin = new THREE.Vector3(mx, u.height / 2, mz);
      const detail = (order: number, levels: [THREE.BufferGeometry, number][], mat: THREE.Material): THREE.LOD => {
        const lod = new THREE.LOD();
        lod.position.copy(origin);
        for (const [geo, from] of levels) {
          geo.translate(-origin.x, -origin.y, -origin.z);
          const mesh = new THREE.Mesh(geo, mat);
          mesh.renderOrder = order;
          lod.addLevel(mesh, from);
        }
        this.group.add(lod);
        return lod;
      };

      // Its wall (hatched, the hatching drifting round with the swirl and up).
      // (Just an outline of where its lines are: the air moves only along the lines.)
      const cell = 16;
      {
        const tex = hatch.clone();
        tex.repeat.set(Math.round(along / cell), Math.round(round / cell));
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false });
        const wall = detail(1, [[new THREE.TubeGeometry(curve, spine.length, u.radius, 24, false), 0], [new THREE.TubeGeometry(curve, Math.ceil(spine.length / 2), u.radius, 12, false), FAR]], mat);
        wall.visible = false;
        this.outlines.push(wall);
        this.flows.push({ tex, along: (u.strength * 0.12) / cell, round: (-u.swirl * 0.5) / cell });
      }

      // Its lines: the air's paths up it (traced in world.ts, the very lines its
      // air flows along: the only force it has), coloured by how hard the air
      // rises there (pale where it's weak, through yellow, to red where it's
      // strongest), dashes flowing up them.
      const near: THREE.BufferGeometry[] = [], mid: THREE.BufferGeometry[] = [], far: THREE.BufferGeometry[] = [];
      const radius = Math.max(1.8, lineWidth(u) * 0.12);
      const first = this.strands.length;
      for (const line of u.lines) {
        if (line.pts.length < 4) continue;
        // (Drawn along the line's smooth curve, the very one its air flows along: two points a stretch.)
        const smooth = sampleLine(line, 2);
        const cols = smooth.heat.flatMap((h) => heat(h));
        // Its lengths along it (for the dashes, and for the arrows riding it).
        const pts = smooth.pts.map((p) => new THREE.Vector3(...p));
        const lengths = [0];
        for (let i = 1; i < pts.length; i++) lengths.push(lengths[i - 1] + pts[i].distanceTo(pts[i - 1]));
        // (A square tube with a ring every other point, near; a three-sided one with fewer rings, further off.)
        near.push(tube(smooth.pts, lengths, cols, radius, 4, 2));
        mid.push(tube(smooth.pts, lengths, cols, radius, 3, 4));
        far.push(tube(smooth.pts, lengths, cols, radius * 1.3, 3, 8));
        this.strands.push({ u, pts, lengths, cols, heat: smooth.heat });
      }
      const tex = dash.clone();
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true, alphaMap: tex, transparent: true, opacity: 0.95, depthWrite: false });
      const lines = detail(2, [[mergeGeometries(near)!, 0], [mergeGeometries(mid)!, NEAR], [mergeGeometries(far)!, FAR]], mat);
      lines.visible = false;
      this.flowLines.push(lines);
      this.flows.push({ tex, along: -(u.strength * 0.3) / 40, round: 0 });

      // And the same lines as wisps of cloud streaming up them.
      if (this.strands.length > first) {
        const wisp = new THREE.Mesh(wispGeometry(u, this.strands.slice(first), random(Math.floor(u.x * 7 + u.z * 13) >>> 0)), this.wispMat);
        wisp.renderOrder = 2;
        wisp.frustumCulled = true;
        this.group.add(wisp);
        this.wisps.push({ u, mesh: wisp });
      }

      // A ring on the ground where it starts (when there is ground).
      if (this.world.bottom === undefined) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(u.radius * 0.97, u.radius, 64), new THREE.MeshBasicMaterial({ color: 0xfff2a8, side: THREE.DoubleSide }));
        ring.rotation.x = -Math.PI / 2;
        const [bx, bz] = updraftCentre(u, 0);
        ring.position.set(bx, 0.2, bz);
        ring.visible = false;
        this.outlines.push(ring);
        this.group.add(ring);
      }
    }

    // Arrows riding the streamlines: a shaft and a head, 1 long, pointing along +y.
    const shaft = new THREE.CylinderGeometry(0.06, 0.06, 0.6, 5, 1, true).translate(0, 0.3, 0);
    const head = new THREE.ConeGeometry(0.2, 0.4, 7).translate(0, 0.8, 0);
    const arrow = mergeGeometries([shaft, head])!;
    this.strands.forEach((st, i) => {
      const n = Math.max(2, Math.round(st.lengths[st.lengths.length - 1] / 160));
      for (let k = 0; k < n; k++) this.arrowSlots.push({ strand: i, at: (k + rnd() * 0.5) / n });
    });
    // (Each updraft's arrows, together: only the updrafts near the camera have theirs drawn.)
    let from = 0;
    for (const u of this.world.updrafts) {
      let to = from;
      while (to < this.arrowSlots.length && this.strands[this.arrowSlots[to].strand].u === u) to++;
      this.arrowsOf.push({ u, from, to });
      from = to;
    }
    this.arrows = new THREE.InstancedMesh(arrow, new THREE.MeshBasicMaterial({ color: 0xffffff }), this.arrowSlots.length);
    this.arrows.frustumCulled = false;
    this.arrows.visible = false;
    this.group.add(this.arrows);
    this.update(0);
  }

  /**
   * The flow, moved on: the hatching and dashes drifting, and the arrows
   * riding up their lines. Only the arrows of updrafts within ARROW_RANGE
   * of `eye` (the camera) are placed and drawn; where the rest are isn't
   * worked out until they're near (it goes by the time alone).
   */
  update(dt: number, eye?: THREE.Vector3) {
    this.time += dt;
    for (const f of this.flows) { f.tex.offset.x = this.time * f.along; f.tex.offset.y = this.time * f.round; }
    this.wispMat.uniforms.uTime.value = this.time;
    // (The wisps of updrafts too far off to see aren't drawn at all.)
    for (const { u, mesh } of this.wisps) {
      if (this.showArrows) { mesh.visible = false; continue; }
      if (!eye) { mesh.visible = true; continue; }
      const [cx, cz] = updraftCentre(u, Math.max(0, Math.min(eye.y, u.height)));
      mesh.visible = Math.hypot(eye.x - cx, eye.z - cz) - u.radius < this.wispMat.uniforms.uRange.value;
    }
    const { m, q, up, dir, col, scale, pos } = TMP;
    let n = 0;
    for (const { u, from, to } of this.showArrows ? this.arrowsOf : []) {
      if (eye) {
        // (From the camera to its middle at the camera's height, less its radius.)
        const [cx, cz] = updraftCentre(u, Math.max(0, Math.min(eye.y, u.height)));
        if (Math.hypot(eye.x - cx, eye.z - cz) - u.radius > ARROW_RANGE) continue;
      }
      for (let i = from; i < to; i++) {
        const a = this.arrowSlots[i], st = this.strands[a.strand], lengths = st.lengths, L = lengths[lengths.length - 1];
        // Riding at a third of how fast the air rises, round the loop of the strand.
        const s = ((a.at + (this.time * st.u.strength * 0.3) / L) % 1) * L;
        // (Which stretch of the line that's on: found by halving.)
        let lo = 1, hi = lengths.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (lengths[mid] < s) lo = mid + 1; else hi = mid; }
        const k = lo, f = (s - lengths[k - 1]) / Math.max(lengths[k] - lengths[k - 1], 1e-6);
        pos.copy(st.pts[k - 1]).lerp(st.pts[k], f);
        dir.subVectors(st.pts[k], st.pts[k - 1]).normalize();
        q.setFromUnitVectors(up, dir);
        // Growing in at the bottom and shrinking out at the top.
        const size = Math.min(24, st.u.radius * 0.18) * Math.max(0, Math.min(1, s / 40, (L - s) / 60));
        m.compose(pos, q, scale.set(size, size, size));
        this.arrows.setMatrixAt(n, m);
        this.arrows.setColorAt(n, col.setRGB(st.cols[k * 3], st.cols[k * 3 + 1], st.cols[k * 3 + 2]));
        n++;
      }
    }
    this.arrows.count = n;
    // (Only the arrows placed go to the graphics card, not the whole world's.)
    const im = this.arrows.instanceMatrix, ic = this.arrows.instanceColor;
    im.clearUpdateRanges(); im.addUpdateRange(0, n * 16); im.needsUpdate = n > 0;
    if (ic) { ic.clearUpdateRanges(); ic.addUpdateRange(0, n * 3); ic.needsUpdate = n > 0; }
  }
}

/** How far off (m, from an updraft's middle) it's drawn in less detail, and in least. */
const NEAR = 900, FAR = 2000;

/**
 * A tube along a line's points, built directly (three.js's own tube fits a
 * spline through them first and measures along it, which is most of the
 * time it takes to load): a ring of `sides` every `stride` points, each
 * ring square to the line there, its frame carried along from the last so
 * it doesn't twist. Coloured as its points are (cols, three a point); u is
 * metres along the line over the dash's length (40 m), v round it.
 */
function tube(pts: readonly (readonly number[])[], lengths: number[], cols: number[], radius: number, sides: number, stride: number): THREE.BufferGeometry {
  const at: number[] = [];
  for (let i = 0; i < pts.length - 1; i += stride) at.push(i);
  at.push(pts.length - 1);
  const rings = at.length, per = sides + 1;
  const position = new Float32Array(rings * per * 3), color = new Float32Array(rings * per * 3), uv = new Float32Array(rings * per * 2);
  let nx = 1, ny = 0, nz = 0;
  for (let k = 0; k < rings; k++) {
    const i = at[k], a = pts[at[Math.max(0, k - 1)]], b = pts[at[Math.min(rings - 1, k + 1)]], p = pts[i];
    let tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    // (The last ring's normal, made square to this one's direction.)
    const d = nx * tx + ny * ty + nz * tz;
    nx -= tx * d; ny -= ty * d; nz -= tz * d;
    let nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-4) { nx = -tz; ny = 0; nz = tx; nl = Math.hypot(nx, nz) || 1; }
    nx /= nl; ny /= nl; nz /= nl;
    const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
    for (let j = 0; j < per; j++) {
      const ang = (j / sides) * Math.PI * 2, c = Math.cos(ang) * radius, sn = Math.sin(ang) * radius, o = (k * per + j) * 3;
      position[o] = p[0] + nx * c + bx * sn; position[o + 1] = p[1] + ny * c + by * sn; position[o + 2] = p[2] + nz * c + bz * sn;
      color[o] = cols[i * 3]; color[o + 1] = cols[i * 3 + 1]; color[o + 2] = cols[i * 3 + 2];
      uv[(k * per + j) * 2] = lengths[i] / 40; uv[(k * per + j) * 2 + 1] = j / sides;
    }
  }
  const index = new Uint32Array((rings - 1) * sides * 6);
  let w = 0;
  for (let k = 0; k < rings - 1; k++) for (let j = 0; j < sides; j++) {
    const a = k * per + j, b = a + per;
    index[w++] = a; index[w++] = b; index[w++] = a + 1; index[w++] = b; index[w++] = b + 1; index[w++] = a + 1;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}

/** How near (m, from its edge) an updraft has to be for its arrows to be drawn. (Its wisps': the options' Wisp distance.) */
const ARROW_RANGE = 1500;
const TMP = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), up: new THREE.Vector3(0, 1, 0), dir: new THREE.Vector3(), col: new THREE.Color(), scale: new THREE.Vector3(), pos: new THREE.Vector3() };

function heat(share: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, share));
  if (t < 0.5) { const k = t / 0.5; return [1, 0.97 - 0.12 * k, 0.8 - 0.6 * k]; }
  const k = (t - 0.5) / 0.5;
  return [1, 0.85 - 0.6 * k, 0.2 - 0.12 * k];
}

/**
 * The wisps along one updraft's lines: for each line, a thin tube of cloud
 * down its curve, a ring of six points every other point of it. The tube is
 * only where the wisps could be: what of it is cloud, and how much, is worked
 * out through it in the shader (wispMaterial), so they're solid things in the
 * air, the same from the side, from below or straight along the line.
 */
function wispGeometry(u: Updraft, strands: { pts: THREE.Vector3[]; lengths: number[]; heat: number[] }[], rnd: () => number): THREE.BufferGeometry {
  const R = Math.min(9, Math.max(4, u.radius * 0.04)), speed = u.strength * 0.3, SIDES = 6, per = SIDES + 1;
  const axis: number[] = [], radial: number[] = [], tan: number[] = [], wisp: number[] = [], heat: number[] = [], index: number[] = [];
  const t = new THREE.Vector3(), n1 = new THREE.Vector3(), n2 = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  for (const st of strands) {
    const seed = rnd(), m = st.pts.length;
    const at: number[] = [];
    for (let i = 0; i < m - 1; i += 2) at.push(i);
    at.push(m - 1);
    const first = axis.length / 3;
    let prev: THREE.Vector3 | null = null;
    for (const i of at) {
      t.subVectors(st.pts[Math.min(m - 1, i + 1)], st.pts[Math.max(0, i - 1)]).normalize();
      // (Its frame carried along from the last ring, so the tube doesn't twist.)
      if (prev) n1.copy(prev).addScaledVector(t, -prev.dot(t)); else n1.crossVectors(t, UP);
      if (n1.lengthSq() < 1e-6) n1.set(1, 0, 0);
      n1.normalize();
      prev = n1.clone();
      n2.crossVectors(t, n1);
      const p = st.pts[i];
      for (let j = 0; j < per; j++) {
        const a = (j / SIDES) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        axis.push(p.x, p.y, p.z);
        radial.push(n1.x * c + n2.x * s, n1.y * c + n2.y * s, n1.z * c + n2.z * s);
        tan.push(t.x, t.y, t.z);
        wisp.push(st.lengths[i], seed, speed, R);
        heat.push(st.heat[i] ?? 0.5);
      }
    }
    for (let k = 0; k < at.length - 1; k++) for (let j = 0; j < SIDES; j++) {
      const a = first + k * per + j, b = a + per;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(axis), 3));
  geo.setAttribute('aRadial', new THREE.BufferAttribute(new Float32Array(radial), 3));
  geo.setAttribute('aTan', new THREE.BufferAttribute(new Float32Array(tan), 3));
  geo.setAttribute('aWisp', new THREE.BufferAttribute(new Float32Array(wisp), 4));
  geo.setAttribute('aHeat', new THREE.BufferAttribute(new Float32Array(heat), 1));
  geo.setIndex(index);
  geo.computeBoundingSphere();
  geo.boundingSphere!.radius += R * 4;
  return geo;
}

/**
 * Wisps of cloud, as solid things: each fragment of a line's tube looks on
 * through it, along the line of sight, from where it enters to where it
 * leaves, and adds up the cloud it passes on the way (a few points along
 * it): how far each is from the line's core against how thick the wisp is
 * there (thin at a wisp's tail, fullest at its head, nothing in the gaps
 * between wisps), all streaming up the line: two trains of them to a line,
 * coiling round each other at their own speeds, each wisp two fine strands
 * of cloud, streaky and broken along their length, solid at its head (the
 * strands run together), fading to almost nothing down its tail, and each
 * its own length, thickness and gap before it: wispy from the side,
 * and seen along the line, a few soft threads coiling away. Lit on its sun side, shaded away from it, in the
 * clouds' colours. Faded near the camera, over the last third of the wisps'
 * draw distance, and into the haze.
 */
function wispMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTime: { value: 0 },
      uSun: { value: new THREE.Color('#fff6e4') },
      uShade: { value: new THREE.Color('#6aa6f0') },
      uSunDir: { value: new THREE.Vector3(0.5, 1, 0.3).normalize() },
      uOpacity: { value: 0.9 },
      uRange: { value: 2500 },
    }]),
    fog: true,
    transparent: true,
    depthWrite: false,
    // (Both sides: whichever way the tube's faces wind, the side it's looked into from works it out; the far side,
    // where the line of sight leaves it, adds nothing.)
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 aRadial; // out from the line's core
      attribute vec3 aTan;    // along the line
      attribute vec4 aWisp;   // metres along the line; seed; speed up it (m/s); the tube's radius (m)
      attribute float aHeat;  // how hard it lifts there (0-1)
      varying vec3 vWorld;
      varying vec3 vAxis;
      varying vec3 vTan;
      varying vec4 vWisp;
      varying float vHeat;
      varying float vThin;
      varying float vDepth;
      void main() {
        // (Never thinner than a couple of pixels: far off, a wider tube, its cloud thinned to match.)
        vec4 c = modelViewMatrix * vec4(position, 1.0);
        float r = max(aWisp.w, -c.z * 0.0015);
        vThin = aWisp.w / r;
        vec4 w = modelMatrix * vec4(position + aRadial * r * 1.15, 1.0);
        vWorld = w.xyz;
        vAxis = (modelMatrix * vec4(position, 1.0)).xyz;
        vTan = normalize(aTan);
        vWisp = vec4(aWisp.xyz, r);
        vHeat = aHeat;
        vec4 mv = viewMatrix * w;
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSun;
      uniform vec3 uShade;
      uniform vec3 uSunDir;
      uniform float uOpacity;
      uniform float uRange;
      uniform float fogNear;
      uniform float fogFar;
      varying vec3 vWorld;
      varying vec3 vAxis;
      varying vec3 vTan;
      varying vec4 vWisp;
      varying float vHeat;
      varying float vThin;
      varying float vDepth;
      float hash(float n) { return fract(sin(n) * 43758.5453); }
      float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      /**
       * A train of wisps up the line, at sm metres along it (moved with them): the wisp there, how much of it (its
       * head solid, fading to nothing down its tail), how far along it (0 tail, 1 head), and how thick it is. Each
       * its own: where in its stretch it starts, how long it is (a short dash to a long streak), how thick, and the
       * odd one missing, so they come at no even spacing.
       */
      vec3 wispAt(float sm, float seed, float period) {
        float q = sm / period + seed * 7.0;
        vec3 best = vec3(0.0, -1.0, 0.0);
        // (This stretch's wisp, and the next ones', whose long tails may reach back into this.)
        for (int n = 0; n < 3; n++) {
          float cell = floor(q) + float(n), f = q - cell;
          float h1 = hash(cell * 1.37 + seed * 91.0), h2 = hash(cell * 2.71 + seed * 37.0), h3 = hash(cell * 5.13 + seed * 13.0);
          float there = step(0.12 - vHeat * 0.08, hash(cell * 3.11 + seed * 53.0));
          // Its head somewhere in its stretch; its length (a short dash to a long streak), its tail reaching back.
          float headAt = mix(0.3, 1.0, h1), len = mix(0.35, 1.0, pow(h2, 0.7)) * 1.9 * headAt;
          float x = (f - (headAt - len)) / len;
          if (x < 0.0 || x > 1.0 || there < 0.5) continue;
          // (Its head a crisp rounded front, a half circle over about half its width; its tail fading away down its length.)
          float toHead = (1.0 - x) * len * period, rr = vWisp.w * 0.5;
          float front = toHead < rr ? sqrt(max(0.0, 1.0 - (rr - toHead) * (rr - toHead) / (rr * rr))) : 1.0;
          float cap = front * mix(0.12, 1.0, pow(smoothstep(0.0, 0.9, x), 1.4));
          if (cap > best.x) best = vec3(cap, x, mix(0.6, 1.3, h3));
        }
        return best;
      }
      void main() {
        vec3 T = normalize(vTan), D = normalize(vWorld - cameraPosition);
        float R = vWisp.w, seed = vWisp.y;
        // From where the line of sight enters the tube, on to where it leaves it (the core taken as straight that far).
        vec3 O = vWorld - vAxis;
        float u0 = dot(O, T), dt = dot(D, T);
        vec3 Op = O - T * u0, Dp = D - T * dt;
        float dd = max(dot(Dp, Dp), 1e-4);
        float t1 = clamp(-2.0 * dot(Op, Dp) / dd, 0.0, R * 10.0);
        float s0 = vWisp.x + u0;
        // A frame across the line, to place its strands in.
        vec3 B1 = normalize(cross(T, abs(T.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), B2 = cross(T, B1);
        // The cloud it passes, a few points along the way. Two trains of wisps ride each line, at their own speeds and
        // spacings, coiling round each other; each wisp two fine strands twisting loosely together, streaky and
        // broken along their length, run together into a solid head.
        float sum = 0.0, headness = 0.0, lit = 0.0;
        for (int i = 0; i < 16; i++) {
          float t = t1 * (float(i) + 0.5) / 16.0;
          vec3 X = Op + Dp * t;
          vec2 c = vec2(dot(X, B1), dot(X, B2)) / R;
          float s = s0 + dt * t;
          float rho = 0.0, head = 0.0;
          for (int k = 0; k < 2; k++) {
            float fk = float(k), sk = seed + fk * 0.37;
            float sm = s - uTime * vWisp.z * (1.0 + 0.35 * fk);
            vec3 w = wispAt(sm, sk, 45.0 + 25.0 * fk);
            if (w.x <= 0.0) continue;
            float headF = smoothstep(0.45, 0.95, w.y);
            // (Its train off the core a little, coiling round it.)
            float ta = fk * 3.14159 + s * 0.012 + sk * 20.0;
            vec2 ck = 0.32 * vec2(cos(ta), sin(ta));
            float r_ = 0.0;
            for (int j = 0; j < 2; j++) {
              float fj = float(j);
              float ang = fj * 3.14159 + sm * (0.03 + 0.01 * fj) + sk * 40.0;
              float rad = (0.08 + 0.07 * sin(sm * 0.017 + fj * 1.7 + sk * 9.0)) * (1.0 - headF);
              vec2 d = c - ck - rad * vec2(cos(ang), sin(ang));
              float wj = (0.11 + 0.03 * sin(sm * 0.029 + fj * 2.3) + 0.09 * headF) * w.z;
              float streak = mix(smoothstep(0.25, 0.8, noise(vec2(sm * 0.05 + fj * 17.0, sk * 11.0 + fj))), 1.0, headF);
              r_ += exp(-dot(d, d) / (wj * wj)) * streak;
            }
            rho += r_ * w.x;
            head += r_ * w.x * smoothstep(0.1, 0.95, w.y);
          }
          float step_ = t1 / 16.0;
          sum += rho * step_;
          headness += head * step_;
          lit += rho * step_ * (dot(normalize(X + 1e-4), uSunDir) * 0.5 + 0.5);
        }
        float a = 1.0 - exp(-3.0 * sum / R);
        a *= uOpacity * (0.55 + 0.45 * vHeat) * vThin;
        a *= smoothstep(6.0, 45.0, vDepth) * (1.0 - smoothstep(uRange * 0.65, uRange, vDepth)) * (1.0 - smoothstep(fogNear, fogFar, vDepth));
        if (a < 0.003) discard;
        float k = sum > 1e-4 ? 1.0 / sum : 0.0;
        vec3 col = mix(uShade, uSun, clamp(0.35 + 0.35 * headness * k + 0.4 * lit * k, 0.0, 1.0));
        gl_FragColor = vec4(col, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
