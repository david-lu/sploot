/**
 * soar: the ruin kit's sections as meshes (see ruins.ts for what each is). Each kind is modelled once, in metres
 * with the middle of its foot at the origin, at three levels of detail, and named as the baked pack's buildings
 * are (b<id>_building_lod<k>, b<id>_rebar_lod0), so city.ts instances, dissolves, shelters, shades and collides
 * them exactly as it did the pack.
 *
 * The towers are closed shells: walls and floors only where they can be seen, no hollow storeys. The look is the
 * massing's (service shafts, cantilevered blocks); the walls are blind slabs standing 1.5 m proud of the core behind
 * them, parted by deep channels, so they read at any distance without a busy grid. No windows.
 * The concrete is the pack's own texture, laid on in metres (WALL_TILE_METRES to a repeat) by each face's own direction.
 */
import * as THREE from 'three';
import {
  BODY_HEIGHT, BRIDGE, BROKEN_FLOORS, BUNKER, CAP, CHAMFER, CREST, CROWN, DEFAULT_DESTRUCTION, FLOOR, FRAME, HALO, HEAD, JENGA, LOBBY, LOUVRE, PODS,
  JOINT, JUTTING, COLONNADE, COLONNADED, HAT, BEVEL, BEVELLED, inset, inwards, bodyOutline, LAUNCH, launchHead, PRONGS, RING, MITRE, HORNS, FLARE, mitreInset, hornsOf, SAUCER, SLAB, SLOT, SPAN, SPIRE, STEPS, TAPER, WEDGE, BUTTRESS, spanSolids, cutPoly, inCut3, clip3, bayCell, bayTop, bodySolids, cutBy, headSize, jengaSlab, octagon,
  outline, podsOf, saucerRadius, wingOf, type Cut as Chunk, type KindSpec, type Plane, type Rect,
} from './ruins';
import { cutPour, cutterFaces } from './blockCuts';
import { detailBlock, type ServicePipe } from './blockDetail';
import { roofSurface } from './roofSurface';
import { blockedBy, drawEquipment, type Equipment } from './blockEquipment';
import { rng } from './kitBlocks';
import { RuinDebris } from './ruinDebris';
import { rubbleUV } from './rubblePaint';
import { RuinEdges, type Surface } from './ruinEdges';
import { seedAt } from './ruinVectors';

type V3 = [number, number, number];
type P2 = [number, number];
/** Metres to one repeat of the wall texture. */
export const WALL_TILE_METRES = 7;

/** Triangles with normals and UVs, every face its own corners (flat shading, hard creases). */
class Geo {
  constructor(private readonly minArea = 1e-6) {}
  readonly p: number[] = [];
  readonly n: number[] = [];
  readonly uv: number[] = [];
  /** If wanted, the panels' prisms the walls stand out in (so a cut can show their thickness: see solidCut). */
  prisms?: { poly: P2[]; y0: number; y1: number }[];
  /** And the sloped pieces' (fins, raked blocks): each a frustum between two outlines with the same corners. */
  hulls?: { lower: P2[]; y0: number; upper: P2[]; y1: number }[];

  /** A flat convex polygon, turned to face `out`. Its UVs follow its own plane: level ones by x and z, the rest by height and the run along them. */
  face(pts: V3[], out?: V3, corners?: V3[]) {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const len = Math.hypot(nx, ny, nz);
    if (len < this.minArea) return;
    nx /= len; ny /= len; nz /= len;
    if (out && nx * out[0] + ny * out[1] + nz * out[2] < 0) { pts = [...pts].reverse(); nx = -nx; ny = -ny; nz = -nz; }
    const level = Math.abs(ny) > 0.7;
    const tl = Math.hypot(nz, nx) || 1, tx = nz / tl, tz = -nx / tl;
    const uvOf = (q: V3): P2 => (level ? [q[0] / WALL_TILE_METRES, q[2] / WALL_TILE_METRES] : [(q[0] * tx + q[2] * tz) / WALL_TILE_METRES, q[1] / WALL_TILE_METRES]);
    for (let i = 1; i < pts.length - 1; i++) {
      if (pts.length > 3 && Math.abs(dot(cross(sub(pts[i], pts[0]), sub(pts[i + 1], pts[0])), [nx, ny, nz])) < this.minArea * 0.1) continue;
      for (const q of [pts[0], pts[i], pts[i + 1]]) {
        corners?.push(q);
        this.p.push(q[0], q[1], q[2]);
        this.n.push(nx, ny, nz);
        this.uv.push(...uvOf(q));
      }
    }
  }

  /** An axis-aligned box. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, bottom = true) {
    this.obox([(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], [(x1 - x0) / 2, 0, 0], [0, (y1 - y0) / 2, 0], [0, 0, (z1 - z0) / 2], bottom);
  }

  /** A box about its centre, by its three half-axes. */
  obox(c: V3, a: V3, b: V3, d: V3, bottom = true) {
    const axes: [V3, V3, V3][] = [[a, b, d], [b, d, a], [d, a, b]];
    for (const [u, v, w] of axes) for (const s of [-1, 1]) {
      const out: V3 = [u[0] * s, u[1] * s, u[2] * s];
      if (!bottom && out[1] < -0.9 * Math.hypot(...out)) continue;
      const q = (i: number, j: number): V3 => [c[0] + s * u[0] + i * v[0] + j * w[0], c[1] + s * u[1] + i * v[1] + j * w[1], c[2] + s * u[2] + i * v[2] + j * w[2]];
      this.face([q(-1, -1), q(1, -1), q(1, 1), q(-1, 1)], out);
    }
  }

  /** A box from one point to another, `w` by `h` across (a beam, a bar, a brace). */
  beam(from: V3, to: V3, w: number, h = w) {
    const dir: V3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const len = Math.hypot(...dir);
    if (len < 1e-4) return;
    const f: V3 = [dir[0] / len, dir[1] / len, dir[2] / len];
    const ref: V3 = Math.abs(f[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const s = norm(cross(f, ref)), u = cross(s, f);
    this.obox([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2], scale(f, len / 2), scale(s, w / 2), scale(u, h / 2));
  }

  /** The sides of a convex polygon between two heights, each facing away from its middle (or towards it). */
  sides(poly: P2[], y0: number, y1: number, inward = false) {
    if (y1 - y0 < 1e-4) return;
    const [cx, cz] = centroid(poly);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-4) continue;
      const mx = (a[0] + b[0]) / 2 - cx, mz = (a[1] + b[1]) / 2 - cz, k = inward ? -1 : 1;
      this.face([[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]], [mx * k, 0, mz * k]);
    }
  }

  cap(poly: P2[], y: number, up: boolean) {
    this.face(poly.map(([x, z]) => [x, y, z] as V3), [0, up ? 1 : -1, 0]);
  }

  /** The faces between two convex polygons with the same corners at two heights: a raked roof, a saucer's underside. */
  frustum(lower: P2[], y0: number, upper: P2[], y1: number) {
    // On a thin, sloping rail its upper ring may sit entirely to one
    // side of its base. Test the facing at the midpoint of both rings.
    const [cx, cz] = centroid([...lower, ...upper]);
    for (let i = 0; i < lower.length; i++) {
      const j = (i + 1) % lower.length, a = lower[i], b = lower[j], c = upper[j], d = upper[i];
      const mx = (a[0] + b[0] + c[0] + d[0]) / 4 - cx, mz = (a[1] + b[1] + c[1] + d[1]) / 4 - cz;
      this.face([[a[0], y0, a[1]], [b[0], y0, b[1]], [c[0], y1, c[1]], [d[0], y1, d[1]]], [mx, 0, mz]);
    }
  }

  /**
   * A stack of layers, each a convex polygon with the same corners as the next, between two heights. Where one
   * layer is wider than the next, the ledge between them faces up; narrower, it's a soffit facing down.
   */
  stack(layers: { poly: P2[]; y0: number; y1: number }[], bottom = true, top = true) {
    layers.forEach((l, i) => {
      this.sides(l.poly, l.y0, l.y1);
      const next = layers[i + 1];
      if (!next) return;
      for (let k = 0; k < l.poly.length; k++) {
        const a = l.poly[k], b = l.poly[(k + 1) % l.poly.length], c = next.poly[(k + 1) % l.poly.length], d = next.poly[k];
        const quad: P2[] = [a, b, c, d];
        if (Math.abs(area2(quad)) < 1e-3) continue;
        const [mx, mz] = centroid(quad);
        const under = inside(next.poly, mx, mz);
        this.face(quad.map(([x, z]) => [x, l.y1, z] as V3), [0, under ? -1 : 1, 0]);
      }
    });
    if (bottom) this.cap(layers[0].poly, layers[0].y0, false);
    if (top) this.cap(layers[layers.length - 1].poly, layers[layers.length - 1].y1, true);
  }

  get empty() { return this.p.length === 0; }

  /**
   * No two faces in one plane, facing the same way: where a triangle lies over one before it, that part of it goes
   * (they'd z-fight: the depth test can't tell them apart). One material and UVs by the plane, so it's the same
   * surface whichever is kept.
   */
  distinct() {
    const P = this.p, N = this.n, U = this.uv, T = P.length / 9, eps = 1e-4;
    // (Each triangle in 2D along its plane's main axis, its box there, and its plane, to find the ones over others.)
    const AX = new Uint8Array(T), D = new Float64Array(T), box = new Float64Array(T * 4), groups = new Map<string, number[]>(), keys: [string, number][] = [];
    const flat = (q: V3, ax: number): P2 => (ax === 0 ? [q[1], q[2]] : ax === 1 ? [q[2], q[0]] : [q[0], q[1]]);
    const vert = (t: number, j: number): V3 => [P[t * 9 + j * 3], P[t * 9 + j * 3 + 1], P[t * 9 + j * 3 + 2]];
    for (let t = 0; t < T; t++) {
      const nx = N[t * 9], ny = N[t * 9 + 1], nz = N[t * 9 + 2], a0 = Math.abs(nx), a1 = Math.abs(ny), a2 = Math.abs(nz);
      const ax = a0 > a1 ? (a0 > a2 ? 0 : 2) : a1 > a2 ? 1 : 2, d = nx * P[t * 9] + ny * P[t * 9 + 1] + nz * P[t * 9 + 2];
      AX[t] = ax; D[t] = d;
      let l0 = Infinity, l1 = Infinity, h0 = -Infinity, h1 = -Infinity;
      for (let j = 0; j < 3; j++) { const f = flat(vert(t, j), ax); l0 = Math.min(l0, f[0]); l1 = Math.min(l1, f[1]); h0 = Math.max(h0, f[0]); h1 = Math.max(h1, f[1]); }
      box[t * 4] = l0; box[t * 4 + 1] = l1; box[t * 4 + 2] = h0; box[t * 4 + 3] = h1;
      const nk = `${Math.round(nx * 1e3)},${Math.round(ny * 1e3)},${Math.round(nz * 1e3)}|`, dk = Math.round(d * 1e3);
      keys.push([nk, dk]);
      const k = nk + dk;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(t);
    }
    const area = (poly: P2[]) => poly.reduce((s, q, i) => { const r = poly[(i + 1) % poly.length]; return s + q[0] * r[1] - r[0] * q[1]; }, 0) / 2;
    const out = new Geo();
    for (let t = 0; t < T; t++) {
      // The ones before it in its plane whose boxes overlap its own.
      const [nk, dk] = keys[t], under: number[] = [];
      for (const k of [dk - 1, dk, dk + 1]) for (const o of groups.get(nk + k) ?? []) {
        if (o >= t) break;
        if (AX[o] !== AX[t] || Math.abs(D[o] - D[t]) > eps) continue;
        if (box[o * 4] < box[t * 4 + 2] - eps && box[o * 4 + 2] > box[t * 4] + eps && box[o * 4 + 1] < box[t * 4 + 3] - eps && box[o * 4 + 3] > box[t * 4 + 1] + eps) under.push(o);
      }
      if (!under.length) {
        for (let i = 0; i < 9; i++) { out.p.push(P[t * 9 + i]); out.n.push(N[t * 9 + i]); }
        for (let i = 0; i < 6; i++) out.uv.push(U[t * 6 + i]);
        continue;
      }
      const ax = AX[t], v = [0, 1, 2].map(j => vert(t, j)), uv: P2[] = [0, 1, 2].map(j => [U[t * 6 + j * 2], U[t * 6 + j * 2 + 1]]), n: V3 = [N[t * 9], N[t * 9 + 1], N[t * 9 + 2]];
      const f = v.map(q => flat(q, ax));
      let pieces: P2[][] = [f];
      for (const o of under) {
        let c = [0, 1, 2].map(j => flat(vert(o, j), ax));
        if (area(c) < 0) c = [...c].reverse();
        // (Only where they truly overlap: two that just share an edge are left whole.)
        let common: P2[] = f;
        for (let i = 0; i < 3 && common.length >= 3; i++) {
          const a = c[i], b = c[(i + 1) % 3], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, keep: P2[] = [];
          const side = (q: P2) => ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / L - 1e-4;
          common.forEach((q, j) => {
            const r = common[(j + 1) % common.length], sq = side(q), sr = side(r);
            if (sq > 0) keep.push(q);
            if ((sq > 0) !== (sr > 0)) keep.push([q[0] + (r[0] - q[0]) * (sq / (sq - sr)), q[1] + (r[1] - q[1]) * (sq / (sq - sr))]);
          });
          common = keep;
        }
        if (common.length < 3 || Math.abs(area(common)) < 1e-4) continue;
        const next: P2[][] = [];
        for (const piece of pieces) {
          // (What's outside each of its edges in turn is kept; what's inside them all lies over it, and goes.)
          let rest = piece;
          for (let i = 0; i < 3 && rest.length >= 3; i++) {
            const a = c[i], b = c[(i + 1) % 3], side = (q: P2) => (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]);
            const inside_: P2[] = [], outside: P2[] = [];
            rest.forEach((q, j) => {
              const r = rest[(j + 1) % rest.length], sq = side(q), sr = side(r);
              if (sq > 0) inside_.push(q); else outside.push(q);
              if ((sq > 0) !== (sr > 0) && sq !== sr) { const m: P2 = [q[0] + (r[0] - q[0]) * (sq / (sq - sr)), q[1] + (r[1] - q[1]) * (sq / (sq - sr))]; inside_.push(m); outside.push(m); }
            });
            if (outside.length >= 3 && Math.abs(area(outside)) > 1e-5) next.push(outside);
            rest = inside_;
          }
        }
        pieces = next;
        if (!pieces.length) break;
      }
      // Back to 3D on its plane, its UVs where they were (they run linearly over it).
      const [f0, f1, f2] = f, den = (f1[0] - f0[0]) * (f2[1] - f0[1]) - (f2[0] - f0[0]) * (f1[1] - f0[1]);
      const lift = (q: P2): { p: V3; uv: P2 } => {
        const b1 = ((q[0] - f0[0]) * (f2[1] - f0[1]) - (f2[0] - f0[0]) * (q[1] - f0[1])) / den, b2 = ((f1[0] - f0[0]) * (q[1] - f0[1]) - (q[0] - f0[0]) * (f1[1] - f0[1])) / den, b0 = 1 - b1 - b2;
        return { p: [0, 1, 2].map(i => b0 * v[0][i] + b1 * v[1][i] + b2 * v[2][i]) as V3, uv: [b0 * uv[0][0] + b1 * uv[1][0] + b2 * uv[2][0], b0 * uv[0][1] + b1 * uv[1][1] + b2 * uv[2][1]] };
      };
      const whole = pieces.length === 1 && pieces[0] === f;
      for (const piece of pieces) {
        const q = whole ? v.map((p, i) => ({ p, uv: uv[i] })) : piece.map(lift);
        for (let i = 1; i < q.length - 1; i++) for (const w of [q[0], q[i], q[i + 1]]) { out.p.push(...w.p); out.n.push(...n); out.uv.push(...w.uv); }
      }
    }
    this.p.length = this.n.length = this.uv.length = 0;
    append(this, out);
  }


  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    // (city.ts reads the walls' triangles by index, as the baked pack has them.)
    g.setIndex(Array.from({ length: this.p.length / 3 }, (_, i) => i));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const norm = (a: V3): V3 => scale(a, 1 / (Math.hypot(...a) || 1));
const centroid = (poly: P2[]): P2 => [poly.reduce((s, p) => s + p[0], 0) / poly.length, poly.reduce((s, p) => s + p[1], 0) / poly.length];
const area2 = (poly: P2[]) => poly.reduce((s, p, i) => { const q = poly[(i + 1) % poly.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0);
/** Strictly inside a convex polygon (either winding). */
function inside(poly: P2[], x: number, z: number) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez);
    if (l < 1e-6) continue;
    const c = (ex * (z - a[1]) - ez * (x - a[0])) / l;
    if (Math.abs(c) < 1e-3) return false;
    const s = Math.sign(c);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** A convex polygon clipped to the inside of another (Sutherland-Hodgman). */
function clip(subject: P2[], by: P2[]): P2[] {
  const n = inwards(by);
  let out = subject;
  for (let i = 0; i < by.length && out.length; i++) {
    const a = by[i], [nx, nz] = n[i];
    const side = (p: P2) => (p[0] - a[0]) * nx + (p[1] - a[1]) * nz;
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const p = input[k], q = input[(k + 1) % input.length], sp = side(p), sq = side(q);
      if (sp >= -1e-6) out.push(p);
      if ((sp >= -1e-6) !== (sq >= -1e-6)) {
        const t = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
  }
  return out.filter((p, i) => { const q = out[(i + 1) % out.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4; });
}

/** A half-plane as a big polygon: the side of the line through (px, pz) with normal (nx, nz) that it points away from. */
function half(px: number, pz: number, nx: number, nz: number): P2[] {
  const t: P2 = [-nz, nx], B = 1e4;
  return [[px + t[0] * B, pz + t[1] * B], [px + t[0] * B - nx * B, pz + t[1] * B - nz * B], [px - t[0] * B - nx * B, pz - t[1] * B - nz * B], [px - t[0] * B, pz - t[1] * B]];
}

/** A rectangle's outline, its corners in outline('rect')'s order (edge 0 along z0, 1 along x0, 2 along z1, 3 along x1). */
const rectPoly = (r: Rect): P2[] => [[r.x1, r.z0], [r.x0, r.z0], [r.x0, r.z1], [r.x1, r.z1]];
const scaled = (poly: P2[], f: number): P2[] => poly.map(([x, z]) => [x * f, z * f]);

// ----------------------------------------------------------------------------------------------------------------
// Walls: panels standing proud of a core, parted by slots.

/** How deep a wall's panels stand out from its core. */
const DEPTH = 1.5;

/** Along one edge: where its panels stand (metres from its start), and how deep the recesses between them go. */
interface EdgeRelief { proud: [number, number][]; depth: number }
type Pattern = (edge: number, len: number) => EdgeRelief;
/** A recess `w` wide in the middle at `at`: a slot, or a broader channel. */
type Cut = { at: number; w: number };

/** Panels along an edge `len` long, parted by recesses. */
function parted(len: number, cuts: Cut[], depth = DEPTH): EdgeRelief {
  const proud: [number, number][] = [];
  let s = 0;
  for (const c of cuts.filter(c => c.at - c.w / 2 > 0.4 && c.at + c.w / 2 < len - 0.4).sort((a, b) => a.at - b.at)) {
    const a = c.at - c.w / 2, b = c.at + c.w / 2;
    if (a > s + 0.3) proud.push([s, a]);
    s = Math.max(s, b);
  }
  if (len > s + 0.3) proud.push([s, len]);
  return { proud, depth };
}
const sheer = (len: number, depth = DEPTH): EdgeRelief => ({ proud: [[0, len]], depth });
const groove = (depth = DEPTH): EdgeRelief => ({ proud: [], depth });

/** A family's walls, edge by edge. */
function wallPattern(k: KindSpec): Pattern {
  switch (k.system) {
    // The corners cut back into deep grooves; each face two broad slabs either side of a deep channel down its middle
    // (its conduits up it: see conduits).
    case 'obelisk': return (i, len) => (i % 2 === 0 ? groove(1.6) : parted(len, [{ at: len / 2, w: Math.min(CONDUIT.channel, 0.4 * len) }], 1.6));
    // A drum: plain, a slit down each of the four sides square to the axes.
    case 'ringed': return (i, len) => (i % 4 === 3 ? parted(len, [{ at: len / 2, w: Math.min(2, len * 0.3) }], 1.4) : sheer(len, 1.4));
    // A slender core: its cut corners grooved, a broad channel down each face.
    case 'podded': return (i, len) => (i % 2 === 0 ? groove(1.2) : parted(len, [{ at: len / 2, w: 0.34 * len }]));
    default: return (i, len) => {
      // Slots in from each corner (the corners read as piers); between, one broad slab, its storeys cast as strips
      // right across it (brutalist: the faces stay whole), a deep recess down the middle of only the longest.
      if (len < 9) return sheer(len);
      // (The monolith: piers at its corners, a deep channel between them; down a long face three, piers between.)
      if (k.system === 'monolith') return len > 44 ? parted(len, [0.2, 0.5, 0.8].map(t => ({ at: len * t, w: len * 0.19 })), 1.3) : parted(len, [{ at: len / 2, w: len * (i % 2 ? 0.4 : 0.5) }], 1.3);
      const cuts: Cut[] = [{ at: 3.2, w: 1.4 }, { at: len - 3.2, w: 1.4 }];
      if (len > 40) cuts.push({ at: len / 2, w: 3.2 });
      return parted(len, cuts);
    };
  }
}

/** A head's faces: louvres, close slots all along between solid corners. */
const louvres = (lod: number): Pattern => (_, len) => {
  const step = lod ? 6.4 : 3.2, n = Math.max(0, Math.floor((len - 4.8) / step));
  return parted(len, Array.from({ length: n }, (_, j) => ({ at: len / 2 + (j - (n - 1) / 2) * step, w: 1 })), 0.9);
};

/** A wall's outline, the core behind its panels, and each edge's panels (none at the far level: the core's the wall). */
interface Skin { poly: P2[]; inner: P2[]; edges: EdgeRelief[] | null }
function skin(poly: P2[], pattern: Pattern, lod: number): Skin {
  if (lod >= 2) return { poly, inner: poly, edges: null };
  const edges = poly.map((a, i) => { const b = poly[(i + 1) % poly.length]; return pattern(i, Math.hypot(b[0] - a[0], b[1] - a[1])); });
  return { poly, inner: inset(poly, edges.map(e => e.depth)), edges };
}

interface ReliefOptions {
  /** How high a panel at (x, z) stands: the spans of it left (default the whole height). */
  spans?: (x: number, z: number) => [number, number][];
  /** Lines (x = a, z = b) the panels are parted at, so each part takes its own spans. */
  splitX?: number[]; splitZ?: number[];
  /** Close the panels' tops where they reach y1 (default: something stands on them there). */
  capTop?: boolean;
  /** A reveal round the whole tower `reveal` deep at the top of every `band` metres from y0. */
  band?: number; reveal?: number;
  /** Clad the backs of the wide recesses (channels, grooves) here. */
  steel?: Geo;
}

/** How wide a recess is clad at its back: channels and grooves, not the narrow slots. */
const CLAD = 2.4;

/**
 * A wall's panels from y0 to y1 (its core is drawn by the caller, whole or in pieces). Each panel is a prism from
 * the outline in to the core; where two meet at a corner they're mitred into one, elsewhere their ends are faced.
 */
function relief(g: Geo, s: Skin, y0: number, y1: number, o: ReliefOptions = {}) {
  if (!s.edges) return;
  const { poly, inner, edges } = s, n = inwards(poly), N = poly.length, eps = 1e-4;
  const lens = poly.map((a, i) => { const b = poly[(i + 1) % N]; return Math.hypot(b[0] - a[0], b[1] - a[1]); });
  const V = (p: P2, y: number): V3 => [p[0], y, p[1]];
  const bands = (a: number, b: number): [number, number][] => {
    if (!o.band) return b - a > 0.05 ? [[a, b]] : [];
    const out: [number, number][] = [];
    for (let k = 0; y0 + k * o.band < b - eps; k++) {
      const lo = Math.max(a, y0 + k * o.band), hi = Math.min(b, y0 + (k + 1) * o.band - (o.reveal ?? 0.7));
      if (hi - lo > 0.05) out.push([lo, hi]);
    }
    return out;
  };
  for (let i = 0; i < N; i++) {
    const L = lens[i];
    if (L < 1e-3) continue;
    const a = poly[i], b = poly[(i + 1) % N], t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], ni = n[i], e = edges[i], D = e.depth;
    const p = (i + N - 1) % N, q = (i + 1) % N;
    const mitreStart = edges[p].proud.some(([, s1]) => s1 >= lens[p] - eps), mitreEnd = edges[q].proud.some(([s0]) => s0 <= eps);
    const at = (s: number, d = 0): P2 => [a[0] + t[0] * s + ni[0] * d, a[1] + t[1] * s + ni[1] * d];
    const splits: number[] = [];
    for (const X of o.splitX ?? []) if (Math.abs(t[0]) > 1e-6) splits.push((X - a[0]) / t[0]);
    for (const Z of o.splitZ ?? []) if (Math.abs(t[1]) > 1e-6) splits.push((Z - a[1]) / t[1]);
    const spansAt = (m: P2) => (o.spans ? o.spans(m[0], m[1]) : [[y0, y1]] as [number, number][]);
    for (const [s0, s1] of e.proud) {
      const marks = [s0, ...splits.filter(c => c > s0 + 0.05 && c < s1 - 0.05).sort((u, v) => u - v), s1];
      for (let j = 0; j < marks.length - 1; j++) {
        const p0 = marks[j], p1 = marks[j + 1], atStart = p0 <= eps, atEnd = p1 >= L - eps;
        const o0 = at(p0), o1 = at(p1);
        // (At the outline's corner, in to the core's corner: mitred against the next panel, or slanting into a
        // groove beside it.)
        const i0 = atStart ? inner[i] : at(p0, D), i1 = atEnd ? inner[q] : at(p1, D);
        const faceStart = !(atStart && mitreStart), faceEnd = !(atEnd && mitreEnd);
        for (const [sa, sb] of spansAt(at((p0 + p1) / 2, D / 2))) for (const [ya, yb] of bands(Math.max(y0, sa), Math.min(y1, sb))) {
          g.face([V(o0, ya), V(o1, ya), V(o1, yb), V(o0, yb)], [-ni[0], 0, -ni[1]]);
          if (faceStart) g.face([V(o0, ya), V(i0, ya), V(i0, yb), V(o0, yb)], [-t[0], 0, -t[1]]);
          if (faceEnd) g.face([V(o1, ya), V(i1, ya), V(i1, yb), V(o1, yb)], [t[0], 0, t[1]]);
          const section = [o0, o1, i1, i0];
          g.prisms?.push({ poly: section, y0: ya, y1: yb });
          if (yb < y1 - eps || o.capTop) g.face(section.map(c => V(c, yb)), [0, 1, 0]);
          if (ya > y0 + eps) g.face(section.map(c => V(c, ya)), [0, -1, 0]);
        }
      }
    }
    // Steel at the back of each wide recess, a hand in front of the core.
    if (!o.steel) continue;
    let s = 0;
    for (const [g0, g1] of [...e.proud, [L, L] as [number, number]]) {
      if (g0 - s >= CLAD) {
        const c0: P2 = s <= eps ? [inner[i][0] - ni[0] * 0.06, inner[i][1] - ni[1] * 0.06] : at(s, D - 0.06);
        const c1: P2 = g0 >= L - eps ? [inner[q][0] - ni[0] * 0.06, inner[q][1] - ni[1] * 0.06] : at(g0, D - 0.06);
        for (const [sa, sb] of spansAt(at((s + g0) / 2, D / 2))) for (const [ya, yb] of bands(Math.max(y0, sa), Math.min(y1, sb))) {
          o.steel.face([V(c0, ya), V(c1, ya), V(c1, yb), V(c0, yb)], [-ni[0], 0, -ni[1]]);
        }
      }
      s = g1;
    }
  }
}

/** A family's walls from y0 to y1, core and panels. */
function walls(g: Geo, steel: Geo, k: KindSpec, poly: P2[], y0: number, y1: number, lod: number, o: ReliefOptions = {}) {
  const s = skin(poly, wallPattern(k), lod);
  g.sides(s.inner, y0, y1);
  // (Blind: no windows, nor any row of recesses that would read as them. The faces are whole slabs of concrete.)
  relief(g, s, y0, y1, { steel, ...o });
  return s;
}

/** Steel cladding over a convex prism's sides, a hand out from them. */
function clad(steel: Geo, poly: P2[], y0: number, y1: number) {
  steel.sides(inset(poly, -0.06), y0, y1);
}

/** The reveals round a body: one at its top (where it meets the next), and on a podded core one every two storeys. */
const bodyBands = (k: KindSpec, h: number): ReliefOptions => (k.system === 'podded' || k.system === 'ringed' ? { band: 8, reveal: 0.6 } : { band: h, reveal: 0.7 });
/** The tapering families: each body narrower than the last, so each one's top shows as a ledge. */
const tapers = (k: KindSpec) => k.system === 'obelisk' || k.system === 'ringed';
/** Whether the family's bodies close their own tops (a tapering one's, a jenga stack's slabs, a colonnade's slab): on them, nothing
 * else draws a face up at its foot, or the two would lie in one plane. */
const closesTop = (k: KindSpec) => tapers(k) || k.system === 'jenga' || COLONNADED.has(k.system);

// ----------------------------------------------------------------------------------------------------------------
// The sections.

function body(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const [w, H, d] = k.size;
  if (k.system === 'jenga') return jenga(g, steel, k, lod);
  if (k.system === 'slot') return slot(g, steel, k, lod);
  if (k.system === 'podded') return podded(g, steel, k, lod);
  if (k.system === 'outrigger') outrigger(g, steel, k, lod);
  const j = JOINT[k.system], poly = bodyOutline(k.system, k.plan, w, d);
  // (A tapering body closes its own top, round the narrower one on it; one roofed whole by its breach doesn't.)
  const close = tapers(k) && !(k.role === 'breach' && k.roofed);
  if (!j) {
    // (A colonnade's walls stop under it, their tops closed: the ledge round its foot. A chamfered body's stop at
    // its chamfers, which close the grooves between its panels; its top, the chamfer's.)
    const b = BEVELLED.has(k.system) ? BEVEL.h : 0, top = COLONNADED.has(k.system) ? H - COLONNADE.h : H - b;
    const s = walls(g, steel, k, poly, b, top, lod, { ...bodyBands(k, top - b), capTop: !b && (close || top < H) });
    if (b) {
      const q = inset(poly, BEVEL.in);
      g.frustum(q, 0, poly, b);
      g.cap(poly, b, true);
      g.frustum(poly, H - b, q, H);
      g.cap(poly, H - b, false);
      g.hulls?.push({ lower: q, y0: 0, upper: poly, y1: b }, { lower: poly, y0: H - b, upper: q, y1: H });
      if (close) g.cap(q, H, true);
    } else if (close) g.cap(s.inner, H, true);
    if (top < H) colonnade(g, k, poly, s.inner, H, lod);
    // (Nothing reaching out of a flush one.)
    if (k.flush) return;
    if (k.system === 'monolith') shafts(g, poly, H, lod);
    if (k.system === 'obelisk') { fins(g, k, poly, H); conduits(g, poly, H, lod); }
    if (k.system === 'ringed') flanges(g, k, poly, H);
    if (JUTTING.has(k.system)) juts(g, k, poly, H);
    return;
  }
  // The walls up to the joint, a ledge round it, and the joint: a storey set back, dark, under the next block's soffit.
  const top = H - j.h, core = outline(k.plan, w - 2 * j.inset, d - 2 * j.inset);
  const s = walls(g, steel, k, poly, 0, top, lod, { capTop: true });
  g.cap(poly, 0, false);
  for (let i = 0; i < core.length; i++) {
    const quad: P2[] = [s.inner[i], s.inner[(i + 1) % core.length], core[(i + 1) % core.length], core[i]];
    if (Math.abs(area2(quad)) > 1e-3) g.face(quad.map(([x, z]) => [x, top, z] as V3), [0, 1, 0]);
  }
  g.sides(core, top, H);
  if (lod < 2) clad(steel, core, top + 0.5, H - 0.3);
  if (tapers(k)) g.cap(core, H, true);
}

/** A body's colonnade (see COLONNADE): the ledge round its foot, the core, the columns round it, the slab over them. */
function colonnade(g: Geo, k: KindSpec, poly: P2[], inner: P2[], H: number, lod: number) {
  const C = COLONNADE, [w, , d] = k.size, y0 = H - C.h, y1 = H - C.slab;
  const core = outline(k.plan, w - 2 * C.inset, d - 2 * C.inset) as P2[];
  for (let i = 0; i < core.length; i++) {
    const quad: P2[] = [inner[i], inner[(i + 1) % core.length], core[(i + 1) % core.length], core[i]];
    if (Math.abs(area2(quad)) > 1e-3) g.face(quad.map(([x, z]) => [x, y0, z] as V3), [0, 1, 0]);
  }
  g.sides(core, y0, y1);
  g.prisms?.push({ poly: core, y0, y1 });
  g.stack([{ poly, y0: y1, y1: H }], true, true);
  g.prisms?.push({ poly, y0: y1, y1: H });
  if (lod >= 2) return;
  // Columns along each side at the wall's line, one at each corner and as many between as keep them `pitch` apart.
  const c = C.column / 2, n = inwards(poly);
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], ni = n[i];
    const m = Math.max(1, Math.ceil((L - C.column) / C.pitch));
    for (let q = 0; q < m; q++) {
      const s0 = c + ((L - C.column) * q) / m, mid: P2 = [a[0] + t[0] * s0 + ni[0] * (c + 0.2), a[1] + t[1] * s0 + ni[1] * (c + 0.2)];
      const col: P2[] = [[mid[0] - c, mid[1] - c], [mid[0] + c, mid[1] - c], [mid[0] + c, mid[1] + c], [mid[0] - c, mid[1] + c]];
      const q2 = area2(col) > 0 ? col.reverse() : col;
      g.sides(q2, y0, y1);
      g.prisms?.push({ poly: q2, y0, y1 });
    }
  });
}

/**
 * A monolith's service shafts: a blind shaft of concrete standing out of the middle of each long face, in front of
 * its recess, all the way up (the same on every face, so a tower's bodies, however each is turned, stack into one
 * shaft), a slot down its middle. How far it stands out past the face; how wide it is (a share of the face, and the
 * least and most); the shortest face that has one; the slot's width and depth.
 */
const SHAFT = { out: 2.6, share: 0.2, least: 4.5, most: 8, face: 16, slot: 1, slotDeep: 0.9 };
function shafts(g: Geo, poly: P2[], H: number, lod: number) {
  const n = inwards(poly), S = SHAFT;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < S.face) continue;
    const t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], ni = n[i], half = Math.min(S.most, Math.max(S.least, S.share * L)) / 2;
    // (Its back well into the core, so it never shares the core's face.)
    const rect = (s0: number, s1: number, out: number): P2[] => {
      const at = (s: number, d: number): P2 => [a[0] + t[0] * s - ni[0] * d, a[1] + t[1] * s - ni[1] * d];
      return [at(s0, -2), at(s1, -2), at(s1, out), at(s0, out)];
    };
    const m = L / 2, parts: [number, number, number][] = lod < 2
      ? [[m - half, m - S.slot / 2, S.out], [m + S.slot / 2, m + half, S.out], [m - S.slot / 2, m + S.slot / 2, S.out - S.slotDeep]]
      : [[m - half, m + half, S.out]];
    for (const [s0, s1, out] of parts) {
      let q = rect(s0, s1, out);
      if (area2(q) > 0) q = q.reverse();
      g.stack([{ poly: q, y0: 0, y1: H }]);
      g.prisms?.push({ poly: q, y0: 0, y1: H });
    }
  }
}

/**
 * An obelisk's fins: a blade out of each cut corner, its outer edge raked out as it climbs, from next to nothing at
 * the body's foot to its full reach at its top, where it stops; the next body's starts small again. Up a tower they
 * make a sawtooth, a serrated silhouette (sci-fi: a hull's vanes, not a building's). How thick; how far out at the
 * top (at most, and as a share of the lesser side) and at the foot; how far in from the body's foot and top.
 */
const FIN = { thick: 1.6, most: 7, share: 0.2, foot: 0.4, gap: 0.6 };
function fins(g: Geo, k: KindSpec, poly: P2[], H: number) {
  const n = inwards(poly), F = FIN, reach = Math.min(F.most, F.share * Math.min(k.size[0], k.size[2]));
  poly.forEach((a, i) => {
    if (i % 2) return;
    const b = poly[(i + 1) % poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], ni = n[i];
    // (From well inside the corner's groove, so it never shares the core's face.)
    const blade = (out: number): P2[] => {
      const at = (s: number, d: number): P2 => [a[0] + t[0] * s - ni[0] * d, a[1] + t[1] * s - ni[1] * d];
      const q = [at(L / 2 - F.thick / 2, -2.5), at(L / 2 + F.thick / 2, -2.5), at(L / 2 + F.thick / 2, out), at(L / 2 - F.thick / 2, out)];
      return area2(q) > 0 ? q.reverse() : q;
    };
    solidFrustum(g, blade(F.foot), F.gap, blade(reach), H - F.gap, true);
  });
}

/**
 * A ringed drum's flanges: thin plates right round it, standing well out, each carried on a raked soffit out of
 * the wall: a spine of discs up the tower (sci-fi), between the landing rings at the bodies' joints. How far out (at
 * most, and as a share of the lesser side), how thick, how far down the wall the soffit rakes, and where up a body.
 */
const FLANGE = { most: 4.5, share: 0.14, thick: 0.9, rake: 2.8, at: [0.25, 0.75] };
function flanges(g: Geo, k: KindSpec, poly: P2[], H: number) {
  const F = FLANGE, out = Math.min(F.most, F.share * Math.min(k.size[0], k.size[2])), plate = inset(poly, -out), root = inset(poly, 0.3);
  for (const f of F.at) {
    const y = FLOOR * Math.round((f * H) / FLOOR);
    g.frustum(root, y - F.rake, plate, y);
    g.hulls?.push({ lower: root, y0: y - F.rake, upper: plate, y1: y });
    g.stack([{ poly: plate, y0: y, y1: y + F.thick }], false, true);
    g.prisms?.push({ poly: plate, y0: y, y1: y + F.thick });
  }
}

/**
 * An obelisk's conduits: a pair of great pipes up the channel down the middle of each broad face, all the way up
 * (the same on every face, so a tower's bodies stack into one run), standing out of it past the face, clamped by a
 * collar every three storeys. The channel's width; each pipe's radius, how far apart the two, how far their fronts
 * stand past the face; the collars' radius, how far apart and how tall.
 */
const CONDUIT = { channel: 6, r: 1.05, apart: 2.5, proud: 0.6, collar: 1.4, every: 3 * FLOOR, band: 1.2 };
function conduits(g: Geo, poly: P2[], H: number, lod: number) {
  const n = inwards(poly), C = CONDUIT;
  // (Square ducts, not round pipes: nothing round is faked with many facets.)
  const ring = (cx: number, cz: number, r: number): P2[] => {
    const q: P2[] = [[cx - r, cz - r], [cx + r, cz - r], [cx + r, cz + r], [cx - r, cz + r]];
    return area2(q) > 0 ? q.reverse() : q;
  };
  poly.forEach((a, i) => {
    if (i % 2 === 0) return;
    const b = poly[(i + 1) % poly.length], ni = n[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]), t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    for (const side of [-1, 1]) {
      const along = (side * C.apart) / 2, back = C.r - C.proud;
      const m: P2 = [(a[0] + b[0]) / 2 + t[0] * along + ni[0] * back, (a[1] + b[1]) / 2 + t[1] * along + ni[1] * back];
      const pipe = ring(m[0], m[1], C.r);
      g.sides(pipe, 0, H);
      g.prisms?.push({ poly: pipe, y0: 0, y1: H });
      if (lod >= 2) continue;
      // (The collars a little apart up the two, so no two of their faces lie in one plane.)
      for (let y = C.every / 2 + (side > 0 ? 0.5 : 0); y + C.band < H; y += C.every) {
        const collar = ring(m[0], m[1], C.collar);
        g.stack([{ poly: collar, y0: y, y1: y + C.band }], true, true);
        g.prisms?.push({ poly: collar, y0: y, y1: y + C.band });
      }
    }
  });
}

/**
 * A body's cantilevered blocks: one blind block of concrete (sometimes a second, on a face round the corner) three
 * to five storeys tall, pushed out of a face off its middle, carried on a raked soffit back into the wall under it.
 * Where, and which face, by the kind's seed; the next body of the tower is swung round (ruins.ts JUTTING), so up a
 * tower they go from side to side. How far one stands out (at most, and as a share of the lesser side); how wide (a
 * share of the face, least and most); how far down the wall its soffit rakes (a share of how far out); the
 * narrowest face that has one.
 */
const JUT = { most: 9, share: 0.24, width: 0.6, least: 10, widest: 28, rake: 1.4, face: 14 };
function juts(g: Geo, k: KindSpec, poly: P2[], H: number) {
  const r = rng(k.seed * 13 + 5), n = inwards(poly), J = JUT, out = Math.min(J.most, J.share * Math.min(k.size[0], k.size[2]));
  const faces = poly.map((a, i) => ({ i, a, b: poly[(i + 1) % poly.length] })).filter(f => Math.hypot(f.b[0] - f.a[0], f.b[1] - f.a[1]) >= J.face);
  if (!faces.length) return;
  const first = Math.floor(r() * faces.length), picks = [faces[first]];
  // (A second, round the corner from the first: the face whose direction's square to it.)
  const square = faces.find(f => Math.abs(n[f.i][0] * n[faces[first].i][0] + n[f.i][1] * n[faces[first].i][1]) < 0.1);
  if (square && r() < 0.6) picks.push(square);
  let below = -Infinity;
  for (const { i, a, b } of picks) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]), t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], ni = n[i];
    const wide = Math.min(J.widest, Math.max(J.least, J.width * L), L - 4), s0 = 2 + r() * (L - 4 - wide), s1 = s0 + wide;
    const tall = FLOOR * (3 + Math.floor(r() * 3)), rake = out * J.rake;
    // (Its foot on a floor, clear of the body's foot and top, and not at the same height as the other.)
    let y0 = FLOOR * Math.round(((0.25 + r() * 0.45) * H) / FLOOR);
    if (Math.abs(y0 - below) < tall + FLOOR) y0 = y0 > H / 2 ? y0 - tall - FLOOR * 2 : y0 + tall + FLOOR * 2;
    y0 = Math.max(rake + FLOOR, Math.min(H - tall - FLOOR - (COLONNADED.has(k.system) ? COLONNADE.h : 0), y0));
    below = y0;
    // Its plan, `d` out from the face: on a brutalist tower a block, its outer corners chamfered; on a sci-fi one a
    // prow, pointed out from the face. (Its back well inside the wall, so it never shares a face with it. The same
    // corners whatever `d`, so the soffit and the top can be raked between two of them.)
    const at = (s: number, d: number): P2 => [a[0] + t[0] * s - ni[0] * d, a[1] + t[1] * s - ni[1] * d];
    const prow = k.style === 'scifi', mid = (s0 + s1) / 2;
    const plan = (d: number): P2[] => {
      const c = Math.max(0, Math.min(1.6, d * 0.3)), q = prow
        ? [at(s0, -2.5), at(s1, -2.5), at(s1, d * 0.5), at(mid, d), at(s0, d * 0.5)]
        : [at(s0, -2.5), at(s1, -2.5), at(s1, d - c), at(s1 - c, d), at(s0 + c, d), at(s0, d - c)];
      return area2(q) > 0 ? q.reverse() : q;
    };
    const block = plan(out), top = prow ? Math.min(tall / 2, out * 0.6) : 0;
    g.frustum(plan(-0.05), y0 - rake, block, y0);
    g.hulls?.push({ lower: plan(-0.05), y0: y0 - rake, upper: block, y1: y0 });
    g.stack([{ poly: block, y0, y1: y0 + tall - top }], false, !top);
    g.prisms?.push({ poly: block, y0, y1: y0 + tall - top });
    // (A prow's top raked back to the wall, as its soffit is.)
    if (top) solidFrustum(g, block, y0 + tall - top, plan(out * 0.25), y0 + tall);
  }
}

/** Four slabs, each pushed out to the next side round; under each a recessed band, and one round its middle, steel. */
function jenga(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const [w, , d] = k.size, h = BODY_HEIGHT / JENGA.slabs;
  for (let i = 0; i < JENGA.slabs; i++) {
    const a = jengaSlab(i, w, d), b = jengaSlab(i + JENGA.slabs - 1, w, d), y = i * h;
    const both: Rect = { x0: Math.max(a.x0, b.x0), z0: Math.max(a.z0, b.z0), x1: Math.min(a.x1, b.x1), z1: Math.min(a.z1, b.z1) };
    const gap = inset(rectPoly(both), 1.5);
    g.sides(gap, y, y + JENGA.gap);
    const poly = rectPoly(a), mid = y + JENGA.gap + (h - JENGA.gap) / 2, band = inset(poly, 0.8);
    g.stack(lod >= 2 ? [{ poly, y0: y + JENGA.gap, y1: y + h }]
      : [{ poly, y0: y + JENGA.gap, y1: mid - 0.6 }, { poly: band, y0: mid - 0.6, y1: mid + 0.6 }, { poly, y0: mid + 0.6, y1: y + h }]);
    if (lod < 2) { clad(steel, band, mid - 0.6, mid + 0.6); clad(steel, gap, y, y + JENGA.gap); }
  }
}

/** Two halves either side of a canyon, a channel down each of its walls, a bridge across it at the top. */
function slot(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const [w, H, d] = k.size, s = SLOT / 2, pattern = wallPattern(k);
  [rectPoly({ x0: -w / 2, z0: -d / 2, x1: -s, z1: d / 2 }), rectPoly({ x0: s, z0: -d / 2, x1: w / 2, z1: d / 2 })].forEach((poly, h) => {
    const facing = h === 0 ? 3 : 1;
    const sk = skin(poly, (i, len) => (i === facing ? parted(len, [{ at: len / 2, w: 4 }]) : pattern(i, len)), lod);
    g.sides(sk.inner, 0, H);
    relief(g, sk, 0, H, { band: H, reveal: 0.7, steel });
    plates(g, poly, H, [0, 2]);
  });
  g.box(-s - 0.5, H - 4, -d / 2 + DEPTH, s + 0.5, H, d / 2 - DEPTH);
}

/**
 * Armour plates over a slab's broad faces (as the kit's slab towers): on each of the `faces` (edge indices) a thick
 * plate standing out across most of it, up most of the body, its top raked back to the wall; the next body's over
 * it, so up a tower they lap like scales. How much of the face (a share at each end left bare), how far out, how
 * high its foot, how far under the body's top its rake starts and ends.
 */
const PLATE = { margin: 0.12, out: 2.4, foot: 1.2, rake: 7, top: 2 };
function plates(g: Geo, poly: P2[], H: number, faces: number[]) {
  const n = inwards(poly), P = PLATE;
  for (const i of faces) {
    const a = poly[i], b = poly[(i + 1) % poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]), t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], ni = n[i];
    const at = (s: number, d: number): P2 => [a[0] + t[0] * s - ni[0] * d, a[1] + t[1] * s - ni[1] * d];
    // (From well inside the wall, so it never shares the wall's face.)
    const plate = (out: number): P2[] => { const q = [at(L * P.margin, -2.5), at(L * (1 - P.margin), -2.5), at(L * (1 - P.margin), out), at(L * P.margin, out)]; return area2(q) > 0 ? q.reverse() : q; };
    const full = plate(P.out), y1 = H - P.rake;
    g.stack([{ poly: full, y0: P.foot, y1 }], true, false);
    g.prisms?.push({ poly: full, y0: P.foot, y1 });
    solidFrustum(g, full, y1, plate(0.3), H - P.top);
  }
}

/** A slab of floor, ragged: clipped by a line across it at a random slant, keeping the side towards `keep`. */
function ragged(poly: P2[], r: () => number, keep: P2): P2[] {
  const [cx, cz] = centroid(poly), a = r() * Math.PI * 2, k = 0.15 + 0.45 * r();
  const px = cx + (keep[0] - cx) * -k, pz = cz + (keep[1] - cz) * -k;
  // (The cut's normal leans away from the side kept.)
  let nx = Math.cos(a), nz = Math.sin(a);
  if (nx * (keep[0] - px) + nz * (keep[1] - pz) > 0) { nx = -nx; nz = -nz; }
  return clip(poly, half(px, pz, nx, nz));
}

/** A shaft with a block cantilevered off one wall near its top: louvred, a roof on it, steel struts under it. */
function outrigger(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const [w, , d] = k.size, wg = wingOf(k.plan, w, d), poly = rectPoly(wg);
  const s = skin(poly, louvres(lod), lod);
  g.cap(poly, wg.y0, false);
  g.sides(s.inner, wg.y0, wg.y1);
  relief(g, s, wg.y0, wg.y1, { capTop: true });
  g.cap(s.inner, wg.y1, true);
  if (lod >= 2) return;
  // (Out along +x off a rect, +z off a slab.)
  const alongX = k.plan !== 'slab';
  for (const t of [-0.6, 0.6]) {
    const from: V3 = alongX ? [w / 2, wg.y0 - 12, t * (wg.z1 - wg.z0) / 2] : [t * (wg.x1 - wg.x0) / 2, wg.y0 - 12, d / 2];
    const to: V3 = alongX ? [wg.x1 - 1.5, wg.y0 - 0.2, from[2]] : [from[0], wg.y0 - 0.2, wg.z1 - 1.5];
    steel.beam(from, to, 1, 1.4);
  }
}

/** A slender core, and blocks hung off it a side at a time as it climbs: each with a steel slit round it, braced. */
function podded(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const [w, H, d] = k.size, rc = PODS.core * Math.min(w, d);
  walls(g, steel, k, outline('chamfer', rc * 2, rc * 2), 0, H, lod, bodyBands(k, H));
  for (const p of podsOf(w, d)) {
    const poly = rectPoly(p), slit = inset(poly, 0.6), y = p.y1 - 2.2;
    g.stack(lod >= 2 ? [{ poly, y0: p.y0, y1: p.y1 }] : [{ poly, y0: p.y0, y1: y }, { poly: slit, y0: y, y1: y + 1 }, { poly, y0: y + 1, y1: p.y1 }]);
    if (lod >= 2) continue;
    clad(steel, slit, y, y + 1);
    const ox = p.dir === 0 ? 1 : p.dir === 2 ? -1 : 0, oz = p.dir === 1 ? 1 : p.dir === 3 ? -1 : 0;
    const reach = Math.max(p.x1 - p.x0, p.z1 - p.z0) * (ox || oz ? 1 : 0);
    const out = ox ? (ox > 0 ? p.x1 : p.x0) : oz > 0 ? p.z1 : p.z0;
    for (const t of [-0.5, 0.5]) {
      const a = t * PODS.wide * Math.min(w, d) * 0.8;
      const from: V3 = ox ? [ox * rc, p.y0 - 7, a] : [a, p.y0 - 7, oz * rc];
      const to: V3 = ox ? [out - ox * 1.2, p.y0 - 0.1, a] : [a, p.y0 - 0.1, out - oz * 1.2];
      if (reach) steel.beam(from, to, 0.8, 1);
    }
  }
}

// ----------------------------------------------------------------------------------------------------------------
// Chunks taken out: a body's blocks less the cuts laid over them.

type Vert = { p: V3; uv: P2 };

/** A cutter's planes: its outline's sides and its foot and top, each facing out (a point's inside them all). */
function planesOf(c: Chunk): Plane[] {
  if (c.planes) return c.planes;
  const poly = cutPoly(c), [cx, cz] = centroid(poly), out: { n: V3; d: number }[] = [];
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length], ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez);
    if (l < 1e-6) return;
    let nx = ez / l, nz = -ex / l;
    if (nx * (cx - a[0]) + nz * (cz - a[1]) > 0) { nx = -nx; nz = -nz; }
    out.push({ n: [nx, 0, nz], d: nx * a[0] + nz * a[1] });
  });
  out.push({ n: [0, -1, 0], d: -c.y0 }, { n: [0, 1, 0], d: c.y1 });
  return out;
}

/**
 * Every triangle of g less the part of it inside the cut: what's outside each of its faces in turn is kept, the
 * rest goes on to the next face, and what's inside them all is gone. A face lying in one of the cut's own faces
 * stays if it looks into the cut (it's what's left round it), and goes if it looks out; or goes either way, with
 * `own` false: there the cut draws that face itself (two cuts with the same top: one ceiling, not two in one plane).
 */
function subtract(g: Geo, c: Chunk, own = true) {
  const p = g.p.slice(), n = g.n.slice(), uv = g.uv.slice();
  g.p.length = 0; g.n.length = 0; g.uv.length = 0;
  const lo: V3 = [c.x0, c.y0, c.z0], hi: V3 = [c.x1, c.y1, c.z1], eps = 1e-4;
  const planes = planesOf(c);
  const emit = (poly: Vert[], nn: V3) => {
    for (let i = 1; i < poly.length - 1; i++) for (const v of [poly[0], poly[i], poly[i + 1]]) { g.p.push(...v.p); g.n.push(...nn); g.uv.push(...v.uv); }
  };
  const lerp = (a: Vert, b: Vert, t: number): Vert => ({
    p: [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t],
    uv: [a.uv[0] + (b.uv[0] - a.uv[0]) * t, a.uv[1] + (b.uv[1] - a.uv[1]) * t],
  });
  for (let t = 0; t < p.length / 9; t++) {
    const tri: Vert[] = [0, 1, 2].map(j => ({ p: [p[t * 9 + j * 3], p[t * 9 + j * 3 + 1], p[t * 9 + j * 3 + 2]] as V3, uv: [uv[t * 6 + j * 2], uv[t * 6 + j * 2 + 1]] as P2 }));
    const nn: V3 = [n[t * 9], n[t * 9 + 1], n[t * 9 + 2]];
    // (Clear of the cut's box altogether: kept whole.)
    if ([0, 1, 2].some(a => Math.max(...tri.map(v => v.p[a])) < lo[a] - eps || Math.min(...tri.map(v => v.p[a])) > hi[a] + eps)) { emit(tri, nn); continue; }
    let rest = tri;
    for (const pl of planes) {
      const side = (q: Vert) => q.p[0] * pl.n[0] + q.p[1] * pl.n[1] + q.p[2] * pl.n[2] - pl.d;
      if (rest.every(q => Math.abs(side(q)) < eps)) {
        // (In the cut's face: kept if it looks in.)
        if (own && nn[0] * pl.n[0] + nn[1] * pl.n[1] + nn[2] * pl.n[2] < 0) { emit(rest, nn); rest = []; }
        continue;
      }
      const outside: Vert[] = [], inside_: Vert[] = [];
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i], b = rest[(i + 1) % rest.length], sa = side(a), sb = side(b);
        if (sa > eps) outside.push(a); else inside_.push(a);
        if ((sa > eps) !== (sb > eps) && Math.abs(sa - sb) > 1e-9) {
          const m = lerp(a, b, (sa - eps) / (sa - sb));
          outside.push(m); inside_.push(m);
        }
      }
      if (outside.length >= 3) emit(outside, nn);
      rest = inside_;
      if (rest.length < 3) break;
    }
  }
}

/** One Geo's triangles added to another's. */
function append(to: Geo, from: Geo) {
  for (const v of from.p) to.p.push(v);
  for (const v of from.n) to.n.push(v);
  for (const v of from.uv) to.uv.push(v);
}


/** A floor slab's thickness where it shows at a break. */
const SLAB_EDGE = 0.8;

// ----------------------------------------------------------------------------------------------------------------
// Cutting solids. A broken body is closed convex pieces, so whatever a cut leaves has its thickness.

/** A face of a convex solid: a convex polygon, its outward normal, and whether it's drawn. */
interface SolidFace { pts: V3[]; n: V3; shown: boolean }
type Solid = SolidFace[];

/** A frustum: `lower` at y0 to `upper` at y1, the same corners each (both convex), none of its faces drawn (for a
 * cut's sections: see solidCut). */
function frustumOf(lower: P2[], y0: number, upper: P2[], y1: number): Solid {
  const out: Solid = [], N = lower.length;
  const c: V3 = [0, (y0 + y1) / 2, 0];
  for (const [x, z] of [...lower, ...upper]) { c[0] += x / (2 * N); c[2] += z / (2 * N); }
  const face = (pts: V3[]) => {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-6) return;
    let n: V3 = [nx / l, ny / l, nz / l];
    const m = pts[0];
    if ((m[0] - c[0]) * n[0] + (m[1] - c[1]) * n[1] + (m[2] - c[2]) * n[2] < 0) { n = [-n[0], -n[1], -n[2]]; pts = [...pts].reverse(); }
    out.push({ pts, n, shown: false });
  };
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    face([[lower[i][0], y0, lower[i][1]], [lower[j][0], y0, lower[j][1]], [upper[j][0], y1, upper[j][1]], [upper[i][0], y1, upper[i][1]]]);
  }
  face(upper.map(([x, z]) => [x, y1, z] as V3));
  face(lower.map(([x, z]) => [x, y0, z] as V3));
  return out;
}

/** Draw a frustum, its top and (if wanted) its foot closed, and keep it as a hull for a cut's sections. */
function solidFrustum(g: Geo, lower: P2[], y0: number, upper: P2[], y1: number, foot = false) {
  g.frustum(lower, y0, upper, y1);
  g.cap(upper, y1, true);
  if (foot) g.cap(lower, y0, false);
  g.hulls?.push({ lower, y0, upper, y1 });
}

/** A prism: `poly` (convex) from y0 to y1. Which of its faces are drawn: its sides, its top, its foot. */
function prismOf(poly: P2[], y0: number, y1: number, show: { sides: boolean | ((i: number) => boolean); top: boolean; foot: boolean }): Solid {
  const ccw = area2(poly) > 0 ? poly : [...poly].reverse(), out: Solid = [];
  ccw.forEach((a, i) => {
    const b = ccw[(i + 1) % ccw.length], ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez);
    if (l < 1e-6) return;
    // (Counter-clockwise looking down y: outward is (ez, -ex) rotated... worked out from the winding.)
    const n: V3 = [-ez / l, 0, ex / l];
    const side = typeof show.sides === 'function' ? show.sides(i) : show.sides;
    out.push({ pts: [[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]], n, shown: side });
  });
  // (Make each side's normal point away from the middle, whatever the winding worked out to.)
  const [cx, cz] = centroid(ccw);
  for (const f of out) { const m = f.pts[0]; if ((m[0] - cx) * f.n[0] + (m[2] - cz) * f.n[2] < 0) f.n = [-f.n[0], 0, -f.n[2]]; }
  out.push({ pts: ccw.map(([x, z]) => [x, y1, z] as V3), n: [0, 1, 0], shown: show.top });
  out.push({ pts: ccw.map(([x, z]) => [x, y0, z] as V3), n: [0, -1, 0], shown: show.foot });
  return out;
}

/** The part of a solid where n.p <= d, closed by a face in the plane (drawn or not as `capShown`). */
function clipSolid(s: Solid, pl: { n: V3; d: number }, capShown: boolean): Solid {
  const eps = 1e-5, out: Solid = [], on: V3[] = [];
  for (const f of s) {
    const q = clip3(f.pts, pl);
    for (const p of q) if (Math.abs(p[0] * pl.n[0] + p[1] * pl.n[1] + p[2] * pl.n[2] - pl.d) < 1e-4) on.push(p);
    if (q.length >= 3) out.push({ ...f, pts: q });
  }
  if (!out.length) return out;
  // The cap: the points on the plane, in order round their middle.
  const pts: V3[] = [];
  for (const p of on) if (!pts.some(q => Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]) + Math.abs(q[2] - p[2]) < eps * 10)) pts.push(p);
  if (pts.length >= 3) {
    const c = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length] as V3, [0, 0, 0] as V3);
    const u = norm(Math.abs(pl.n[1]) < 0.9 ? cross(pl.n, [0, 1, 0]) : cross(pl.n, [1, 0, 0])), v = cross(pl.n, u);
    pts.sort((a, b) => Math.atan2(dot(sub(a, c), v), dot(sub(a, c), u)) - Math.atan2(dot(sub(b, c), v), dot(sub(b, c), u)));
    out.push({ pts, n: norm(pl.n), shown: capShown });
  }
  return out;
}
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * A solid less a convex cutter (its faces' planes, inside where n.p <= d for all): the closed pieces left. Where a
 * piece is closed by one of the cutter's faces, that's the break, drawn; where only by the splitting between two
 * pieces left, it isn't.
 */
function minusCutter(s: Solid, planes: Plane[]): Solid[] {
  // A tangent plane must not leave a paper-thin copy of a removed solid.
  const outside = (f: Solid, pl: Plane) => f.every(q => q.pts.every(p => dot(p, pl.n) >= pl.d - 1e-6));
  if (planes.some(pl => outside(s, pl))) return [s];
  const out: Solid[] = [];
  let rest = s;
  for (let i = 0; i < planes.length && rest.length; i++) {
    const pl = planes[i], flip = { n: [-pl.n[0], -pl.n[1], -pl.n[2]] as V3, d: -pl.d };
    if (outside(rest, flip)) continue;
    if (outside(rest, pl)) { out.push(rest); break; }
    const piece = clipSolid(rest, flip, false);
    if (piece.length) {
      // (Its cap, the face in this plane: the break where it's within the cutter's later faces, hidden past them.)
      const cap = piece[piece.length - 1];
      if (cap.n[0] === norm(flip.n)[0] && cap.n[1] === norm(flip.n)[1] && cap.n[2] === norm(flip.n)[2]) {
        piece.pop();
        let inside = cap.pts;
        for (let j = i + 1; j < planes.length && inside.length >= 3; j++) {
          const past = clip3(inside, { n: [-planes[j].n[0], -planes[j].n[1], -planes[j].n[2]], d: -planes[j].d });
          if (past.length >= 3) piece.push({ pts: past, n: cap.n, shown: false });
          inside = clip3(inside, planes[j]);
        }
        if (inside.length >= 3) piece.push({ pts: inside, n: cap.n, shown: !pl.internal });
      }
      out.push(piece);
    }
    rest = clipSolid(rest, pl, false);
  }
  return out;
}

/** A solid's box, to skip the cutters nowhere near it. */
const solidBox = (s: Solid) => {
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const f of s) for (const p of f.pts) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
  return { lo, hi };
};

/** How thick a body's outer wall is, inside its face; the columns' size and grid. */
const SHELL = { wall: 0.6, column: 0.9, grid: 9 };

/**
 * A breach drawn as solids. Its faces (the walls, their panels, shafts and blocks) are cut as surfaces; within them the body
 * is built: the outer wall's thickness inside its face, a slab at every storey, columns between on a grid, and the
 * panels standing out in front. Each is a closed convex solid, cut by each cutter into closed pieces, so what's
 * left of a wall, a slab, a column or a panel at a break shows its section: nothing is left paper thin.
 */
function solidCut(g: Geo, bars: Geo, k: KindSpec, lod: number) {
  const cuts = k.cuts ?? [];
  for (const c of cuts) { subtract(g, c); subtract(bars, c); }
  const [w, H, d] = k.size, solids: Solid[] = [];
  const plain = k.role !== 'span' && !JOINT[k.system] && !['jenga', 'slot', 'podded'].includes(k.system);
  const parts: { poly: P2[] | [number, number][]; y0: number; y1: number; bare?: boolean; hull?: boolean }[] = k.role === 'span' ? spanSolids() : bodySolids(k.system, k.plan, w, d);
  for (const bs of parts) {
    // (A chamfer's solid is its hull, below.)
    if (bs.hull) continue;
    const y0 = Math.max(0, bs.y0), y1 = Math.min(H, bs.y1);
    if (y1 - y0 < 1) continue;
    // (The wall's face: the core behind the panels, where the walls are the family's panelled ones.)
    const face = plain && lod < 2 && !bs.bare ? skin(bs.poly as P2[], wallPattern(k), lod).inner : (bs.poly as P2[]), inner = inset(face, SHELL.wall);
    // The outer wall: a piece along each side, its outer face the wall's (drawn already), its inner one drawn.
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length], ia = inner[i], ib = inner[(i + 1) % inner.length];
      const piece = prismOf([a, b, ib, ia], y0, y1, { sides: false, top: false, foot: false });
      // (Its inner face, the one along ia-ib, is seen through a break.)
      for (const f of piece) if (Math.abs(f.n[1]) < 0.5) { const m = f.pts[0], m2 = f.pts[1]; if (Math.hypot(m[0] - ia[0], m[2] - ia[1]) + Math.hypot(m2[0] - ib[0], m2[2] - ib[1]) < 1e-3 || Math.hypot(m[0] - ib[0], m[2] - ib[1]) + Math.hypot(m2[0] - ia[0], m2[2] - ia[1]) < 1e-3) f.shown = true; }
      solids.push(piece);
    });
    // A slab at every storey, its top at the storey's floor.
    for (let Y = Math.ceil((y0 + 0.5) / FLOOR) * FLOOR; Y <= y1 + 1e-6; Y += FLOOR) solids.push(prismOf(inner, Y - SLAB_EDGE, Y, { sides: false, top: true, foot: true }));
    // Columns on a grid between, where they're well inside.
    if (lod < 2) {
      const inn = inset(inner, 1.5), xs = inn.map(p => p[0]), zs = inn.map(p => p[1]), G = SHELL.grid, c = SHELL.column / 2;
      for (let x = Math.ceil(Math.min(...xs) / G) * G; x <= Math.max(...xs); x += G) for (let z = Math.ceil(Math.min(...zs) / G) * G; z <= Math.max(...zs); z += G) {
        if (!inside(inn, x, z)) continue;
        for (let Y = Math.ceil((y0 + 0.5) / FLOOR) * FLOOR; Y <= y1 + 1e-6; Y += FLOOR) if (Y - FLOOR - y0 > -1e-6) solids.push(prismOf([[x - c, z - c], [x + c, z - c], [x + c, z + c], [x - c, z + c]], Y - FLOOR, Y - SLAB_EDGE, { sides: true, top: false, foot: false }));
      }
    }
  }
  // The panels: their faces drawn already; here only for their sections at a break.
  for (const p of g.prisms ?? []) solids.push(prismOf(p.poly, p.y0, p.y1, { sides: false, top: false, foot: false }));
  for (const h of g.hulls ?? []) solids.push(frustumOf(h.lower, h.y0, h.upper, h.y1));
  g.prisms = g.hulls = undefined;
  // Each cutter in turn takes its chunk out of every solid it reaches.
  let pieces = solids;
  for (const c of cuts) {
    const planes = planesOf(c), lo: V3 = [c.x0, c.y0, c.z0], hi: V3 = [c.x1, c.y1, c.z1];
    pieces = pieces.flatMap(s => {
      const b = solidBox(s);
      if ([0, 1, 2].some(a => b.hi[a] <= lo[a] + 1e-4 || b.lo[a] >= hi[a] - 1e-4)) return [s];
      return minusCutter(s, planes);
    });
  }
  for (const s of pieces) for (const f of s) if (f.shown) g.face(f.pts, f.n);
  // Rubble where a cut's foot is floor left to stand on.
  if (lod === 0) {
    const r = rng(k.seed + 43);
    for (const c of cuts) {
      if (c.y0 <= 0.5 || c.y0 >= H - 1) continue;
      const poly = cutPoly(c) as P2[], [cx, cz] = centroid(poly);
      for (let j = 0; j < 4; j++) {
        const v = poly[Math.floor(r() * poly.length) % poly.length], t = 0.15 + 0.35 * r(), px = v[0] + (cx - v[0]) * t, pz = v[1] + (cz - v[1]) * t;
        const sz = 0.8 + 1.4 * r(), yaw = r() * Math.PI, tilt = (r() - 0.5) * 0.5;
        if (Math.abs(px) < w / 2 - 1.5 && Math.abs(pz) < d / 2 - 1.5 && !cuts.some(o => o !== c && inCut3(o, px, c.y0 - 0.5, pz, 0))) g.obox([px, c.y0 + sz * 0.3, pz], [Math.cos(yaw) * sz, tilt * sz, Math.sin(yaw) * sz], [0, sz * 0.5, 0], [-Math.sin(yaw) * sz * 0.8, 0, Math.cos(yaw) * sz * 0.8]);
      }
    }
  }
}






/** A sky lobby: floor and ceiling slabs, the core (clad in steel) and four piers, open between: to fly through. */
function lobby(g: Geo, steel: Geo, k: KindSpec, _lod: number) {
  const [w, , d] = k.size, H = LOBBY;
  const poly = outline(k.plan, w, d);
  g.stack([{ poly, y0: 0, y1: 1.2 }]);
  g.stack([{ poly, y0: H - 1.2, y1: H }], true, false);
  const piers: P2[] = [], cores: P2[][] = [];
  if (k.system === 'slot') {
    for (const sx of [-1, 1]) cores.push(outline('rect', w * 0.2, d * 0.5).map(([x, z]) => [x + sx * w * 0.3, z] as P2));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) piers.push([sx * (w / 2 - 2.6), sz * (d / 2 - 2.6)], [sx * (SLOT / 2 + 2.2), sz * (d / 2 - 2.6)]);
  } else {
    const m = Math.min(w, d);
    cores.push(outline(k.plan === 'chamfer' ? 'chamfer' : 'rect', w * 0.36, d * 0.34));
    const c = CHAMFER * m;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      piers.push(k.plan === 'chamfer' ? [sx * (w / 2 - c / 2 - 1.8), sz * (d / 2 - c / 2 - 1.8)] : [sx * (w / 2 - 2.6), sz * (d / 2 - 2.6)]);
    }
  }
  for (const core of cores) { g.sides(core, 1.2, H - 1.2); clad(steel, core, 1.2, H - 1.2); }
  for (const [px, pz] of piers) g.box(px - 1.3, 1.2, pz - 1.3, px + 1.3, H - 1.2, pz + 1.3, false);
}

function cap(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const [w, , d] = k.size;
  const poly = outline(k.plan, w, d), lip = inset(poly, -0.5), hat = inset(poly, -HAT.out);
  // (A soffit under everything: it closes the slots and canyon of whatever's below.)
  g.cap(poly, 0, false);
  walls(g, steel, k, poly, 0, 3, lod);
  if (k.hat) {
    g.frustum(inset(poly, 0.2), HAT.from, hat, HAT.plate);
    g.stack([{ poly: hat, y0: HAT.plate, y1: HAT.top }], false, true);
  }
  g.stack([{ poly: lip, y0: 3, y1: CAP.roof }], true, true);
}

function crown(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const [w, , d] = k.size;
  const poly = outline(k.plan, w, d);
  const { roof } = CROWN[k.crown!];
  switch (k.crown!) {
    case 'head': {
      // A ledge round a recessed neck; the soffit chamfered out from it to the head, a little wider than the tower;
      // the head's walls the family's own, windowed; a groove under its roof slab.
      // (Unless the family's body has closed its top already.)
      g.cap(poly, 0, false);
      if (!closesTop(k)) g.cap(poly, 0, true);
      const [hw, hd] = headSize(k.plan, w, d), head = rectPoly({ x0: -hw / 2, z0: -hd / 2, x1: hw / 2, z1: hd / 2 });
      const ix = (hw - w) / 2 + 2.5, iz = (hd - d) / 2 + 2.5, neck = inset(head, [iz, ix, iz, ix]), y1 = HEAD.neck - 1.5, y2 = HEAD.neck + 1;
      g.sides(neck, 0, y1);
      g.frustum(neck, y1, head, y2);
      walls(g, steel, k, head, y2, roof - 2, lod, { capTop: true });
      g.stack([{ poly: inset(head, 0.6), y0: roof - 2, y1: roof - 1.4 }, { poly: head, y0: roof - 1.4, y1: roof }], false, true);
      return;
    }
    case 'frame': {
      // A floor, an end wall either side, and the roof across them: the portal between runs right through, its
      // walls clad in steel.
      const t = FRAME.wall * w;
      g.stack([{ poly, y0: 0, y1: FRAME.floor }]);
      for (const sx of [-1, 1]) {
        const end = rectPoly({ x0: sx > 0 ? w / 2 - t : -w / 2, z0: -d / 2, x1: sx > 0 ? w / 2 : -w / 2 + t, z1: d / 2 });
        g.stack(lod >= 2 ? [{ poly: end, y0: FRAME.floor, y1: FRAME.open }]
          : [{ poly: end, y0: FRAME.floor, y1: 6.6 }, { poly: inset(end, 0.6), y0: 6.6, y1: 7.6 }, { poly: end, y0: 7.6, y1: FRAME.open }], false, false);
        const x = sx * (w / 2 - t - 0.06);
        steel.face([[x, FRAME.floor, -d / 2 + 0.6], [x, FRAME.floor, d / 2 - 0.6], [x, FRAME.open, d / 2 - 0.6], [x, FRAME.open, -d / 2 + 0.6]], [-sx, 0, 0]);
      }
      g.stack([{ poly, y0: FRAME.open, y1: roof }], true, true);
      return;
    }
    case 'bunker': {
      // A storey of wall, then raked back at 45 degrees to the roof: a slope to slide down, two huts for cover.
      g.cap(poly, 0, false);
      walls(g, steel, k, poly, 0, BUNKER.wall, lod);
      g.cap(poly, BUNKER.wall, false);
      const top = inset(poly, BUNKER.slope);
      g.frustum(poly, BUNKER.wall, top, roof);
      g.cap(top, roof, true);
      const tw = w - 2 * BUNKER.slope, td = d - 2 * BUNKER.slope;
      if (tw > 14 && td > 6) for (const sx of [-1, 1]) {
        const hx = sx * (tw / 2 - 3.4), hz = (sx > 0 ? 1 : -1) * Math.max(0, td / 2 - 2.6), hd = Math.min(2, td * 0.2);
        g.box(hx - 2.6, roof, hz - hd, hx + 2.6, roof + 3, hz + hd, false);
      }
      return;
    }
    case 'spire': {
      // A foot slab; battered to a dark neck; battered again to a small pad; a rib up each of its four sides,
      // stepping down as it goes out.
      const mid = scaled(poly, SPIRE.mid), top = scaled(poly, SPIRE.top), y1 = SPIRE.stage, y2 = y1 + SPIRE.neck;
      g.stack([{ poly, y0: 0, y1: 1.2 }], true, false);
      g.cap(poly, 1.2, true);
      const foot = inset(poly, 1);
      g.frustum(foot, 1.2, mid, y1);
      g.cap(mid, y1, true);
      const neck = scaled(poly, SPIRE.mid * 0.82);
      g.sides(neck, y1, y2);
      if (lod < 2) clad(steel, neck, y1, y2);
      const over = scaled(poly, SPIRE.mid * 0.94);
      g.cap(over, y2, false);
      g.frustum(over, y2, top, roof);
      g.cap(top, roof, true);
      if (lod < 2) for (const [ax, sg] of [[0, 1], [0, -1], [1, 1], [1, -1]] as [0 | 1, number][]) {
        const half = (ax === 0 ? w : d) / 2, t = Math.max(1.2, (ax === 0 ? d : w) * 0.07);
        // (Three steps of rib, each shorter and further out down the batter.)
        for (const [f0, f1, h] of [[0.36, 0.56, roof + 5], [0.56, 0.76, y1 + 6], [0.76, 0.97, y1 * 0.55]]) {
          const a = half * f0 * sg, b = half * f1 * sg, lo = Math.min(a, b), hi = Math.max(a, b);
          if (ax === 0) g.box(lo, 1.2, -t, hi, h, t, false); else g.box(-t, 1.2, lo, t, h, hi, false);
        }
      }
      return;
    }
    case 'wedge': {
      // The walls, taller towards +x; across them one raked plane up to a ledge along the high side.
      const edge = w / 2 - w * WEDGE.ledge, yAt = (x: number) => (x >= edge ? roof : WEDGE.low + ((roof - WEDGE.low) * (x + w / 2)) / (edge + w / 2));
      g.cap(poly, 0, false);
      // (Split where the rake meets the ledge, so each wall panel's top is one straight line.)
      const ring = cutBy(poly, 0, edge, false), flat = cutBy(poly, 0, edge, true);
      const [ccx, ccz] = centroid(poly);
      for (const part of [ring, flat]) part.forEach((a, i) => {
        const b = part[(i + 1) % part.length];
        // (Not the cut between the two parts.)
        if (Math.abs(a[0] - edge) < 1e-6 && Math.abs(b[0] - edge) < 1e-6) return;
        g.face([[a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], yAt(b[0]), b[1]], [a[0], yAt(a[0]), a[1]]], [(a[0] + b[0]) / 2 - ccx, 0, (a[1] + b[1]) / 2 - ccz]);
      });
      if (ring.length >= 3) g.face(ring.map(([x, z]) => [x, yAt(x), z] as V3), [-(roof - WEDGE.low), edge + w / 2, 0]);
      if (flat.length >= 3) {
        g.cap(flat, roof, true);
      }
      if (lod < 2) for (const sz of [-1, 1]) {
        const z0 = sz * d * 0.22, hw = Math.max(1, d * 0.05), lift = 0.08;
        steel.face([[-w / 2 + 1, yAt(-w / 2 + 1) + lift, z0 - hw], [-w / 2 + 1, yAt(-w / 2 + 1) + lift, z0 + hw], [edge, roof + lift, z0 + hw], [edge, roof + lift, z0 - hw]], [-(roof - WEDGE.low), edge + w / 2, 0]);
      }
      return;
    }
    case 'crest': {
      // A slab, and blades standing across it, each one's top stepped: a roof slab on each part.
      walls(g, steel, k, poly, 0, CREST.base - 0.6, lod);
      g.stack([{ poly: inset(poly, -0.3), y0: CREST.base - 0.6, y1: CREST.base }]);
      for (const b of CREST.blades) {
        const piece = cutBy(cutBy(poly, 0, b.x0 * w, true), 0, b.x1 * w, false);
        for (const [part, top] of [[cutBy(piece, 1, b.split * d, false), b.near], [cutBy(piece, 1, b.split * d, true), b.far]] as [P2[], number][]) {
          if (part.length < 3) continue;
          walls(g, steel, k, part, CREST.base, top - 1.2, lod);
          g.stack([{ poly: inset(part, -0.35), y0: top - 1.2, y1: top }]);
        }
        // (The sleek ones' blades, steel down the faces looking into the canyons.)
        if (k.style === 'scifi' && lod < 2) for (const [x, out] of [[b.x0 * w, -1], [b.x1 * w, 1]]) {
          if (Math.abs(x) > w * 0.45) continue;
          const z = d * 0.24, top = Math.min(b.near, b.far) - 3;
          steel.face([[x + out * 0.06, CREST.base + 1, -z], [x + out * 0.06, CREST.base + 1, z], [x + out * 0.06, top, z], [x + out * 0.06, top, -z]], [out, 0, 0]);
        }
      }
      return;
    }
    case 'mitre': {
      // A ledge round a recessed neck; a few storeys of wall to a cornice; then every side raked in to a pad, a rib
      // up the middle of each: shoulders to slide down, a pad to land on.
      const y0 = MITRE.neck, y1 = y0 + MITRE.wall, top = inset(poly, mitreInset(w, d));
      if (!closesTop(k)) g.cap(poly, 0, true);
      g.sides(inset(poly, 1.6), 0, y0);
      g.cap(poly, y0, false);
      walls(g, steel, k, poly, y0, y1 - 0.9, lod);
      g.stack([{ poly: inset(poly, -0.45), y0: y1 - 0.9, y1 }]);
      g.frustum(poly, y1, top, roof);
      g.cap(top, roof, true);
      if (lod < 2) {
        const m = mitreInset(w, d);
        for (const [ux, uz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const e = ux ? w / 2 : d / 2, t = Math.max(1.4, (ux ? d : w) * 0.06);
          g.beam([ux * e, y1, uz * e], [ux * (e - m), roof - 0.2, uz * (e - m)], ux ? 1.2 : t * 2, ux ? t * 2 : 1.2);
        }
      }
      return;
    }
    case 'flare': {
      // A ledge round a recessed neck; the walls flaring out from it, a rib up each side; and a louvred slab wider
      // than the tower on top, its roof open all round.
      const y1 = FLARE.neck, y2 = y1 + FLARE.cone, core = inset(poly, 2.2), f = 1 + 2 * FLARE.out, head = scaled(poly, f);
      if (!closesTop(k)) g.cap(poly, 0, true);
      g.sides(core, 0, y1);
      g.frustum(core, y1, head, y2);
      const s = skin(head, louvres(lod), lod);
      g.sides(s.inner, y2, roof - 0.8);
      relief(g, s, y2, roof - 0.8);
      g.stack([{ poly: inset(head, -0.35), y0: roof - 0.8, y1: roof }]);
      if (lod < 2) for (const [ux, uz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const e = ux ? w / 2 : d / 2, t = Math.max(1.4, (ux ? d : w) * 0.07);
        g.beam([ux * (e - 2.2), y1, uz * (e - 2.2)], [ux * e * f, y2, uz * e * f], ux ? 1.4 : t * 2, ux ? t * 2 : 1.4);
      }
      if (lod < 2) for (const [dx, tall] of [[-2.2, 13], [2.2, 9]]) steel.box(w * 0.3 + dx - 0.12, roof, -d * 0.3 - 0.12, w * 0.3 + dx + 0.12, roof + tall, -d * 0.3 + 0.12, false);
      return;
    }
    case 'horns': {
      // A storey of wall and a roof with nothing round it; a pylon on each corner, its outer faces plumb, its top
      // just big enough to land on; an aerial on the tall ones.
      g.cap(poly, 0, false);
      walls(g, steel, k, poly, 0, roof - 1, lod);
      g.stack([{ poly: inset(poly, -0.4), y0: roof - 1, y1: roof }]);
      for (const h of hornsOf(k.plan, w, d)) {
        const top = rectPoly(h.top), y = roof + h.tall;
        g.frustum(rectPoly(h), roof, top, y);
        g.cap(top, y, true);
        if (lod < 2) {
          // (A reveal near the top, and the aerial.)
          const band = rectPoly({ x0: h.top.x0 - 0.25, z0: h.top.z0 - 0.25, x1: h.top.x1 + 0.25, z1: h.top.z1 + 0.25 });
          g.stack([{ poly: band, y0: y - 3, y1: y - 2.2 }]);
          if (h.tall === HORNS.tall) steel.box(h.top.x0 + 0.3, y, h.top.z0 + 0.3, h.top.x0 + 0.5, y + 16, h.top.z0 + 0.5, false);
        }
      }
      return;
    }
    case 'stepped': {
      g.stack([{ poly, y0: 0, y1: 1 }]);
      let y = 1;
      g.stack(STEPS.map(([f, h]) => { const l = { poly: scaled(poly, f), y0: y, y1: y + h }; y += h; return l; }), false, true);
      if (lod < 2) clad(steel, scaled(poly, STEPS[1][0]), 1 + STEPS[0][1] + 1.5, 1 + STEPS[0][1] + STEPS[1][1] - 1.5);
      return;
    }
    case 'louvre': {
      // Plates standing out round a recessed steel core, the top one the roof.
      const plate = inset(poly, -LOUVRE.out), core = inset(poly, LOUVRE.core), layers: { poly: P2[]; y0: number; y1: number }[] = [];
      LOUVRE.plates.forEach(([a, b], i) => {
        if (i) { layers.push({ poly: core, y0: LOUVRE.plates[i - 1][1], y1: a }); clad(steel, core, LOUVRE.plates[i - 1][1], a); }
        layers.push({ poly: plate, y0: a, y1: b });
      });
      g.stack(layers, true, true);
      return;
    }
    case 'saucer': {
      // A disc nearly twice the tower's width on a steel neck: a deck to land on, shelter under its steel belly.
      const R = saucerRadius(w, d), rc = 0.32 * Math.min(w, d);
      const neck = octagon(rc), rim = octagon(R);
      g.stack([{ poly, y0: 0, y1: 0.8 }]);
      g.sides(neck, 0.8, SAUCER.under);
      g.frustum(neck, SAUCER.under, rim, SAUCER.rim);
      g.stack([{ poly: rim, y0: SAUCER.rim, y1: roof }], false, true);
      clad(steel, neck, 0.8, SAUCER.under);
      steel.frustum(scaled(neck, 1.004), SAUCER.under - 0.08, scaled(rim, 0.97), SAUCER.rim - 0.08);
      return;
    }
    case 'prongs': {
      // Two blocks forking up off a slab, of different heights, a gap to fly through between them clad in steel;
      // a roof slab on each.
      const gp = PRONGS.gap * w;
      g.stack([{ poly, y0: 0, y1: PRONGS.base }]);
      for (const [piece, top, side] of [[cutBy(poly, 0, gp, true), PRONGS.tall, 1], [cutBy(poly, 0, -gp, false), PRONGS.short, -1]] as [P2[], number, number][]) {
        walls(g, steel, k, piece, PRONGS.base, top - 1.4, lod);
        g.stack([{ poly: inset(piece, -0.4), y0: top - 1.4, y1: top }]);
        const x = side * (gp - 0.06);
        steel.face([[x, PRONGS.base, -d / 2 + 2], [x, PRONGS.base, d / 2 - 2], [x, top - 1.4, d / 2 - 2], [x, top - 1.4, -d / 2 + 2]], [-side, 0, 0]);
      }
      return;
    }
    case 'halo': {
      // A roof, and over it a frame held up on four pylons, reaching out past the walls: a deck in the sky.
      g.stack([{ poly, y0: 0, y1: roof }], true, true);
      const ox = HALO.outer * w, oz = HALO.outer * d, ix = HALO.inner * w, iz = HALO.inner * d, y0 = roof + HALO.lift, y1 = y0 + HALO.thick;
      const sides: Rect[] = [{ x0: ix, x1: ox, z0: -oz, z1: oz }, { x0: -ox, x1: -ix, z0: -oz, z1: oz }, { x0: -ix, x1: ix, z0: iz, z1: oz }, { x0: -ix, x1: ix, z0: -oz, z1: -iz }];
      for (const r of sides) {
        g.box(r.x0, y0, r.z0, r.x1, y1, r.z1);
        if (lod < 2) steel.box(r.x0 + 0.3, y0 - 0.5, r.z0 + 0.3, r.x1 - 0.3, y0, r.z1 - 0.3);
      }
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const px = sx * 0.43 * w, pz = sz * 0.3 * d;
        g.box(px - 0.9, roof, pz - 0.9, px + 0.9, y0, pz + 0.9, false);
        if (lod < 2) clad(steel, rectPoly({ x0: px - 0.9, x1: px + 0.9, z0: pz - 0.9, z1: pz + 0.9 }), roof + 2, y0 - 2);
      }
      return;
    }
  }
}

// ----------------------------------------------------------------------------------------------------------------
// The launch tower (see LAUNCH in ruins.ts).

/** A chamfered square `w` wide. */
const octa = (w: number) => outline('chamfer', w, w) as P2[];
/** The launch tower's walls: glazed channels down the faces (`across` of them) and one down each corner. (An
 * octagon's edges go corner, face, corner, face.) */
const launchWalls = (across: number): Pattern => (i, len) => (i % 2 === 0
  ? parted(len, [{ at: len / 2, w: Math.min(2.6, len * 0.3) }], 1.2)
  : parted(len, Array.from({ length: across }, (_, j) => ({ at: (len * (j + 0.5)) / across, w: 2.6 })), 1.2));

/**
 * The launch roof's deck (LAUNCH.deck): one slab over `area`, its top edge chamfered, standing on the roof slab a
 * margin in from its bevel, so a groove runs round the edge, following its eight sides. The dais stands on it.
 */
function launchDeck(g: Geo, area: P2[], roof: number) {
  const K = LAUNCH.deck, c = K.chamfer;
  g.sides(area, roof - K.sink, roof - c);
  g.frustum(area, roof - c, inset(area, c), roof);
  g.cap(inset(area, c), roof, true);
}

function launch(g: Geo, k: KindSpec, lod: number) {
  const L = LAUNCH, [w, H] = k.size, glass = { steel: g };
  switch (k.part!) {
    case 'foot': {
      g.sides(octa(w), 0, H);
      return;
    }
    case 'podium': {
      // Glazed channels down its faces to a reveal and a slab, its roof the terrace; then the skirt raked in to the
      // shaft.
      const S = w / L.foot, poly = octa(w), top = H - L.slab - L.groove.h;
      const s = skin(poly, launchWalls(1), lod);
      g.sides(s.inner, 0, top);
      relief(g, s, 0, top, { ...glass, capTop: true });
      g.stack([{ poly: inset(poly, L.groove.inset), y0: top, y1: top + L.groove.h }, { poly, y0: top + L.groove.h, y1: H }], false, true);
      g.frustum(octa(L.skirt.w * S), H, octa(L.shaft * S), H + L.skirt.h);
      return;
    }
    case 'shaft': {
      // A recessed collar at its foot, then the panels and channels up to its top.
      const C = L.collar, poly = octa(w), s = skin(poly, launchWalls(1), lod);
      g.cap(poly, 0, true);
      g.sides(inset(poly, C.inset), 0, C.h);
      g.cap(poly, C.h, false);
      g.sides(s.inner, C.h, H);
      // (Its top left open: another of it or the head stands there, and closes it with its own foot.)
      relief(g, s, 0, H, { ...glass, spans: () => [[C.h, H]] });
      return;
    }
    case 'head': {
      const S = w / L.head.w, N = L.neck, y1 = N.h, y2 = y1 + L.soffit.h, roof = launchHead(), top = roof - L.slab - L.groove.h;
      // The shaft's top closed round the neck; the neck, close-slotted glass.
      g.cap(octa(L.shaft * S), 0, true);
      const neck = octa(N.w * S), sn = skin(neck, louvres(lod), lod);
      g.sides(sn.inner, 0, y1);
      relief(g, sn, 0, y1, { capTop: true });
      // Raked brackets out of the neck's faces under the soffit, two to a face.
      const r0 = (N.w * S) / 2, r1 = (L.soffit.w * S) / 2 - 0.5, t = 0.6;
      for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const along of [-0.24, 0.24].map(f => f * N.w * S)) {
        const fin = (r: number): P2[] => {
          const a = Math.min(r0, r) * 0.98, b = r;
          return ax ? rectPoly({ x0: ax > 0 ? a : -b, x1: ax > 0 ? b : -a, z0: along - t, z1: along + t })
            : rectPoly({ x0: along - t, x1: along + t, z0: az > 0 ? a : -b, z1: az > 0 ? b : -a });
        };
        g.frustum(fin(r0 + 0.05), 2, fin(r1), y1);
      }
      // The soffit, chamfered out to the head; the head's panels in two tiers; a groove under its roof slab.
      const head = octa(w);
      g.cap(octa(L.soffit.w * S), y1, false);
      g.frustum(octa(L.soffit.w * S), y1, head, y2);
      const s = skin(head, launchWalls(1), lod);
      g.sides(s.inner, y2, top);
      relief(g, s, y2, top, { ...glass, band: (top - y2) / 2, reveal: 0.8, capTop: true });
      // The roof slab, its edge bevelled off; the deck of tiles on it, up to the roof.
      const K = L.deck, slab = roof - K.sink;
      g.stack([{ poly: inset(head, L.groove.inset), y0: top, y1: top + L.groove.h }, { poly: head, y0: top + L.groove.h, y1: slab - K.bevel }], false, false);
      g.frustum(head, slab - K.bevel, inset(head, K.bevel), slab);
      g.cap(inset(head, K.bevel), slab, true);
      // The dais in the middle, its sides raked; the pad on it.
      const D = L.dais, P = L.pad, dw = D.w * S, pw = P.w * S, y3 = roof + D.h;
      launchDeck(g, inset(head, K.bevel + K.margin), roof);
      g.frustum(octa(dw + 2 * D.rake), roof, octa(dw), y3);
      g.cap(octa(dw), y3, true);
      // (The pad's slab stood on a narrower plinth: a shadow line cut round its foot.)
      const pad = octa(pw);
      g.sides(inset(pad, P.ring), y3, y3 + 0.15);
      g.stack([{ poly: pad, y0: y3 + 0.15, y1: y3 + P.h }]);
      if (lod < 2) {
        // (The pad's marks: a smaller ring stood proud on it, and a bar across each way.)
        const inner = octa(pw * 0.55), hole = inset(inner, 0.5);
        g.stack([{ poly: inner, y0: y3 + P.h, y1: y3 + P.h + 0.12 }], false, true);
        g.cap(hole, y3 + P.h + 0.13, true);
        for (const [ux, uz] of [[1, 0], [0, 1]]) g.box(ux ? -pw * 0.42 : -0.3, y3 + P.h, uz ? -pw * 0.42 : -0.3, ux ? pw * 0.42 : 0.3, y3 + P.h + 0.08, uz ? pw * 0.42 : 0.3, false);
      }
      return;
    }
  }
}

/**
 * A broken top: a floor slab over the whole footprint, then each bay of a grid standing to its own height; the
 * tallest have lost their walls from their top storeys, the slabs left on their columns (a platform a storey).
 * The core stands on above it all as a chimney. Ragged stubs, rubble on the lower floors and ramps of it up to the
 * next, a little rebar.
 */
function broken(g: Geo, bars: Geo, k: KindSpec, lod: number) {
  const [w, , d] = k.size;
  const bays = k.bays!;
  const poly = outline(k.plan, w, d);
  g.stack([{ poly, y0: 0, y1: SLAB }]);
  const s = skin(poly, wallPattern(k), lod);
  const xs = Array.from({ length: bays.nx + 1 }, (_, i) => -w / 2 + (w * i) / bays.nx);
  const zs = Array.from({ length: bays.nz + 1 }, (_, i) => -d / 2 + (d * i) / bays.nz);
  const internal = (a: P2, b: P2) => (Math.abs(a[0] - b[0]) < 1e-4 && xs.slice(1, -1).some(x => Math.abs(a[0] - x) < 1e-4))
    || (Math.abs(a[1] - b[1]) < 1e-4 && zs.slice(1, -1).some(z => Math.abs(a[1] - z) < 1e-4));
  // Each bay: its walls' top (where its bare frame starts) and its own top.
  const cells: { poly: P2[]; outer: boolean[]; top: number; walls: number; floors: number }[] = [];
  const frame = rng(k.seed + 6);
  bays.floors.forEach((f, i) => {
    const c = bayCell(bays, w, d, i);
    const cell = clip(rectPoly(c), poly);
    if (cell.length < 3 || Math.abs(area2(cell)) < 2) { cells.push({ poly: [], outer: [], top: SLAB, walls: SLAB, floors: 0 }); return; }
    const solid = f - bays.frame[i], wallTop = solid > 0 ? bayTop(solid) : SLAB;
    cells.push({ poly: cell, outer: cell.map((a, j) => !internal(a, cell[(j + 1) % cell.length])), top: bayTop(f), walls: wallTop, floors: f });
    const core = clip(cell, s.inner);
    if (solid > 0 && core.length >= 3) g.stack([{ poly: core, y0: SLAB, y1: wallTop }], false, true);
    // The bare frame above: a slab a storey on columns at the bay's corners (some gone), each slab but the top
    // one maybe broken short.
    if (f <= solid) return;
    const slabPoly = clip(cell, inset(poly, 0.3)), [ccx, ccz] = centroid(cell);
    const posts = cell.map(([x, z]) => [x + (ccx - x) * 0.1, z + (ccz - z) * 0.1] as P2);
    for (let j = solid + 1; j <= f; j++) {
      const y1 = bayTop(j), y0 = j - 1 > 0 ? bayTop(j - 1) : SLAB;
      // A ragged floor can expose the underside of the next support.
      for (const [px, pz] of posts) if (frame() > 0.15) g.box(px - 0.6, y0, pz - 0.6, px + 0.6, y1 - 0.5, pz + 0.6);
      const plate = j < f && frame() < 0.4 ? ragged(slabPoly, frame, [0, 0]) : slabPoly;
      if (plate.length >= 3) g.stack([{ poly: plate, y0: y1 - 0.5, y1 }]);
    }
  });
  const stand = (x: number, z: number) => {
    const i = Math.min(bays.nx - 1, Math.max(0, Math.floor(((x + w / 2) / w) * bays.nx)));
    const j = Math.min(bays.nz - 1, Math.max(0, Math.floor(((z + d / 2) / d) * bays.nz)));
    return cells[i + j * bays.nx]?.walls ?? SLAB;
  };
  relief(g, s, SLAB, bayTop(BROKEN_FLOORS), {
    spans: (x, z) => { const t = stand(x, z); return t > SLAB + 0.5 ? [[SLAB, t]] : []; },
    splitX: xs.slice(1, -1), splitZ: zs.slice(1, -1), capTop: true, steel: bars,
  });
  // The chimney: the core, standing on, its top broken.
  if (bays.core.hx) {
    const core = rectPoly({ x0: -w * bays.core.hx, z0: -d * bays.core.hz, x1: w * bays.core.hx, z1: d * bays.core.hz });
    g.stack([{ poly: core, y0: SLAB, y1: bays.core.top }], false, true);
    if (lod < 2) clad(bars, core, bays.core.top - 9, bays.core.top - 6);
  }
  // Ragged stubs: lengths of outer wall standing above the walls' tops. (Each feature draws from its own stream, so
  // the near and middle versions agree where both have it.)
  let r = rng(k.seed + 1);
  if (lod < 2) cells.forEach(({ poly: cell, outer, walls: top, floors, top: bay }) => {
    if (floors <= 0 || bay > top + 0.1) return;
    const n = inwards(cell);
    cell.forEach((a, j) => {
      if (!outer[j] || r() < 0.55) return;
      const b = cell[(j + 1) % cell.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 4) return;
      const part = len * (0.25 + 0.4 * r()), t = (0.5 * part + r() * (len - part)) / len;
      const dir: V3 = [(b[0] - a[0]) / len, 0, (b[1] - a[1]) / len], into: V3 = [n[j][0], 0, n[j][1]];
      const tall = 1 + 2.5 * r();
      g.obox([a[0] + (b[0] - a[0]) * t + into[0] * 0.5, top + tall / 2, a[1] + (b[1] - a[1]) * t + into[2] * 0.5], scale(dir, part / 2), [0, tall / 2, 0], scale(into, 0.5));
    });
  });
  // Ramps of rubble from a lower bay up to its neighbour, against the wall between them.
  r = rng(k.seed + 2);
  const chunks = rng(k.seed + 3);
  for (const [lo, hi] of bays.ramps) {
    const a = bayCell(bays, w, d, lo), b = bayCell(bays, w, d, hi);
    const tl = cells[lo].top, th = cells[hi].top, rise = th - tl;
    if (!cells[lo].poly.length || !cells[hi].poly.length || rise <= 0) continue;
    const sideways = Math.abs(a.x0 - b.x0) > 1e-3;
    const depth = sideways ? a.x1 - a.x0 : a.z1 - a.z0;
    const run = Math.min(Math.max(5.5, rise * 1.8), depth - 0.8);
    if (rise / run > 0.84) continue;
    // The shared wall's line, and the way into the lower bay.
    const edge = sideways ? (b.x0 > a.x0 ? a.x1 : a.x0) : (b.z0 > a.z0 ? a.z1 : a.z0);
    const dir = sideways ? (b.x0 > a.x0 ? -1 : 1) : (b.z0 > a.z0 ? -1 : 1);
    const span = sideways ? [a.z0, a.z1] : [a.x0, a.x1];
    const width = Math.min(3.6, (span[1] - span[0]) * 0.5);
    const mid = span[0] + (span[1] - span[0]) * (0.3 + 0.4 * r());
    const P = (along: number, across: number, y: number): V3 => (sideways ? [edge + dir * along, y, across] : [across, y, edge + dir * along]);
    const s0 = mid - width / 2, s1 = mid + width / 2;
    const A0 = P(0, s0, th + 0.02), A1 = P(0, s1, th + 0.02), B0 = P(0, s0, tl), B1 = P(0, s1, tl), C0 = P(run, s0, tl), C1 = P(run, s1, tl);
    const into: V3 = sideways ? [dir, 0, 0] : [0, 0, dir];
    g.face([A0, A1, C1, C0], [into[0], 2, into[2]]);
    g.face([A0, A1, B1, B0], scale(into, -1));
    g.face([B0, B1, C1, C0], [0, -1, 0]);
    g.face([A0, B0, C0], sideways ? [0, 0, -1] : [-1, 0, 0]);
    g.face([A1, B1, C1], sideways ? [0, 0, 1] : [1, 0, 0]);
    if (lod === 0) for (let q = 0; q < 2; q++) {
      const t = 0.15 + 0.7 * chunks(), sz = 0.6 + 0.8 * chunks(), at = P(run * t, mid + (chunks() - 0.5) * width, tl + rise * (1 - t) + sz * 0.3);
      const yaw = chunks() * Math.PI, tilt = (chunks() - 0.5) * 0.6;
      g.obox(at, [Math.cos(yaw) * sz, tilt * sz, Math.sin(yaw) * sz], [0, sz * 0.6, 0], [-Math.sin(yaw) * sz * 0.7, 0, Math.cos(yaw) * sz * 0.7]);
    }
  }
  // Rubble on the low floors: something to take cover behind.
  r = rng(k.seed + 4);
  if (lod < 2) cells.forEach(({ poly: cell, top, floors }) => {
    if (!cell.length || floors > 2) return;
    const [cx, cz] = centroid(cell);
    const n = 1 + Math.floor(r() * 3);
    for (let q = 0; q < n; q++) {
      const a = cell[Math.floor(r() * cell.length)], t = 0.25 + 0.5 * r();
      const sz = 0.9 + 1.6 * r(), yaw = r() * Math.PI, tilt = (r() - 0.5) * 0.5;
      g.obox([a[0] + (cx - a[0]) * (1 - t), top + sz * 0.35, a[1] + (cz - a[1]) * (1 - t)],
        [Math.cos(yaw) * sz, tilt * sz, Math.sin(yaw) * sz], [0, sz * 0.55, 0], [-Math.sin(yaw) * sz * 0.8, 0, Math.cos(yaw) * sz * 0.8]);
    }
  });
  if (lod > 0) return;
  r = rng(k.seed + 5);
  // A little rebar out of the broken outer edges.
  cells.forEach(({ poly: cell, outer, top, floors }) => {
    if (floors <= 0) return;
    const n = inwards(cell);
    cell.forEach((a, j) => {
      if (!outer[j]) return;
      const b = cell[(j + 1) % cell.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const count = Math.floor(len / 2.4);
      for (let q = 0; q < count; q++) {
        if (r() < 0.5) continue;
        const t = (q + 0.5) / count, px = a[0] + (b[0] - a[0]) * t + n[j][0] * 0.5, pz = a[1] + (b[1] - a[1]) * t + n[j][1] * 0.5;
        const tall = 0.6 + 1.6 * r(), lean = 0.35 * r();
        const ox = -n[j][0] * lean + (r() - 0.5) * 0.3, oz = -n[j][1] * lean + (r() - 0.5) * 0.3;
        bars.beam([px, top - 0.3, pz], [px + ox * tall, top + tall, pz + oz * tall], 0.08);
      }
    });
  });
}

function bridge(g: Geo, steel: Geo, k: KindSpec) {
  const L = BRIDGE.length / 2, W = BRIDGE.width / 2, D = BRIDGE.deck;
  if (k.style === 'brutalist') {
    // A box girder, its top open at both sides: a beam to run along, and to jump off.
    g.box(-L, 0, -W, L, D, W);
    return;
  }
  // A deck on a tapered steel keel, nothing along its edges.
  g.box(-L, D - 0.6, -W, L, D, W);
  const keel: P2[] = [[-W, D - 0.6], [-W * 0.4, 0.1], [W * 0.4, 0.1], [W, D - 0.6]];
  for (let i = 0; i < keel.length - 1; i++) {
    const [z0, y0] = keel[i], [z1, y1] = keel[i + 1];
    g.face([[-L, y0, z0], [L, y0, z0], [L, y1, z1], [-L, y1, z1]], [0, -1, (z0 + z1) / 2]);
    steel.face([[-L, y0 - 0.06, z0 * 1.01], [L, y0 - 0.06, z0 * 1.01], [L, y1 - 0.06, z1 * 1.01], [-L, y1 - 0.06, z1 * 1.01]], [0, -1, (z0 + z1) / 2]);
  }
}

/** A buttress: a fin out from the wall (at z = 0, standing out along +z), its top raked down from the wall to a
 * low toe, a step in it; the sleek ones capped in steel down the rake. A corbel is the same upside down. */
function buttress(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const { out, tall, toe } = BUTTRESS, x = k.size[0] / 2, flip = k.role === 'corbel';
  // Its profile, out (z) and up (y): wall foot, toe, toe's top, a step halfway up the rake, wall top.
  const prof: P2[] = [[0, 0], [out, 0], [out, toe], [out * 0.55, toe + (tall - toe) * 0.42], [out * 0.55, toe + (tall - toe) * 0.5], [out * 0.14, tall], [0, tall]];
  const Y = (y: number) => (flip ? tall - y : y);
  const pts = prof.map(([z, y]) => [z, Y(y)] as P2);
  for (const sx of [-1, 1]) g.face(pts.map(([z, y]) => [sx * x, y, z] as V3), [sx, 0, 0]);
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    // (Not its back, in the wall.)
    if (a[0] === 0 && b[0] === 0) return;
    const nz = b[1] - a[1], ny = -(b[0] - a[0]), s = flip ? -1 : 1;
    g.face([[-x, a[1], a[0]], [x, a[1], a[0]], [x, b[1], b[0]], [-x, b[1], b[0]]], [0, ny * s, nz * s]);
    // A steel strip down each rake of the sleek ones.
    if (k.style === 'scifi' && lod < 2 && Math.abs(b[0] - a[0]) > 0.5 && Math.abs(b[1] - a[1]) > 0.5) {
      const l = Math.hypot(nz, ny), oy = (ny * s / l) * 0.08, oz = (nz * s / l) * 0.08, w = x > 4 ? x * 0.82 : x * 0.5;
      steel.face([[-w, a[1] + oy, a[0] + oz], [w, a[1] + oy, a[0] + oz], [w, b[1] + oy, b[0] + oz], [-w, b[1] + oy, b[0] + oz]], [0, ny * s, nz * s]);
    }
  });
}

/**
 * A battered section: a plinth, then walls raked in to a collar. Ribs stand plumb off the plinth and lean in to
 * meet the rake under the collar, so the wall between them reads as set back; down the sleek ones' rakes a steel
 * strip between the ribs.
 */
function taper(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const [w, H, d] = k.size, { top, plinth, collar } = TAPER;
  const lower = bodyOutline(k.system, k.plan, w, d), upper = bodyOutline(k.system, k.plan, w * top, d * top), y1 = H - collar;
  g.cap(lower, 0, false);
  g.sides(lower, 0, plinth);
  g.frustum(lower, plinth, upper, y1);
  // (A reveal round the collar's top, as round a body's.)
  g.stack([{ poly: upper, y0: y1, y1: H - 0.7 }, { poly: inset(upper, 0.6), y0: H - 0.7, y1: H }], false, false);
  if (lod >= 2) return;
  const knee = plinth + (y1 - plinth) * 0.4, th = 1.1;
  for (let i = 0; i < lower.length; i++) {
    const j = (i + 1) % lower.length, a = lower[i], b = lower[j], c = upper[j], e = upper[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 9) continue;
    const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
    // (Out from the middle.)
    const sgn = uz * (a[0] + b[0]) - ux * (a[1] + b[1]) > 0 ? 1 : -1, nx = uz * sgn, nz = -ux * sgn;
    const at = (t: number, s: number, lift = 0): V3 => {
      const lx = a[0] + (b[0] - a[0]) * t, lz = a[1] + (b[1] - a[1]) * t, hx = e[0] + (c[0] - e[0]) * t, hz = e[1] + (c[1] - e[1]) * t;
      return [lx + (hx - lx) * s + nx * lift, plinth + (y1 - plinth) * s + lift * 0.3, lz + (hz - lz) * s + nz * lift];
    };
    const run = Math.abs((a[0] - e[0]) * nx + (a[1] - e[1]) * nz), up: V3 = [nx * (y1 - plinth), run, nz * (y1 - plinth)];
    const n = Math.max(2, Math.round(len / 13));
    for (let q = 0; q < n; q++) {
      const t = (q + 0.5) / n, foot = at(t, 0), head = at(t, 1), dt = th / len;
      const p0: V3[] = [-1, 1].map(sd => at(t + sd * dt, 0)), p2: V3[] = [-1, 1].map(sd => at(t + sd * dt, 1));
      // (Plumb over its foot to the knee: proud of the rake by as much as the rake's gone in by there.)
      const p1: V3[] = p0.map(p => [p[0], knee, p[2]] as V3);
      g.face([p0[0], p0[1], p1[1], p1[0]], [nx, 0, nz]);
      g.face([p1[0], p1[1], p2[1], p2[0]], [nx * (y1 - knee), Math.hypot(head[0] - foot[0], head[2] - foot[2]), nz * (y1 - knee)]);
      for (const sd of [0, 1]) g.face([p0[sd], p1[sd], p2[sd]], [(sd ? 1 : -1) * ux, 0, (sd ? 1 : -1) * uz]);
    }
    if (k.style !== 'scifi') continue;
    for (let q = 1; q < n; q++) {
      const t = q / n, hw = 0.16 / n;
      steel.face([at(t - hw, 0.05, 0.08), at(t + hw, 0.05, 0.08), at(t + hw, 0.95, 0.08), at(t - hw, 0.95, 0.08)], up);
    }
  }
}

/** A megaspan: a girder storeys deep slung between two towers, its roof a deck behind low parapets, its sides blank
 * concrete (no windows); under the sleek ones a steel keel, under the brutalist ribs. */
function span(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const L = SPAN.length / 2, W = SPAN.width / 2, D = SPAN.deck;
  g.box(-L, 0, -W, L, D, W);
  if (k.style === 'scifi') {
    steel.box(-L, -2.2, -W * 0.45, L, 0.05, W * 0.45);
    if (lod < 2) for (let x = -L + 4; x < L; x += 8) steel.box(x - 0.4, -3.4, -W * 0.2, x + 0.4, -2.1, W * 0.2);
  } else if (lod < 2) {
    for (let x = -L + 2; x < L; x += 6) g.box(x - 0.5, -1.4, -W, x + 0.5, 0.05, W);
  }
}

/** A landing ring: an eight-sided deck out round the tower, its steel underside raked up to a thin rim, struts
 * under it. A broken one has lost a side and the corners either side of it. */
function ring(g: Geo, steel: Geo, k: KindSpec, lod: number) {
  const { outer, inner, height, rim } = RING, o = octagon(outer), n = octagon(inner);
  const lost = (i: number) => k.gap !== undefined && [k.gap, k.gap + 1, k.gap + 7].some(e => e % 8 === i);
  const V = (p: P2, y: number): V3 => [p[0], y, p[1]];
  for (let i = 0; i < 8; i++) {
    if (lost(i)) continue;
    const j = (i + 1) % 8, mx = (o[i][0] + o[j][0]) / 2, mz = (o[i][1] + o[j][1]) / 2;
    g.face([V(n[i], height), V(n[j], height), V(o[j], height), V(o[i], height)], [0, 1, 0]);
    g.face([V(o[i], rim), V(o[j], rim), V(o[j], height), V(o[i], height)], [mx, 0, mz]);
    g.face([V(n[i], 0), V(n[j], 0), V(o[j], rim), V(o[i], rim)], [mx, -40, mz]);
    if (lod < 2) {
      const oi = scaled(o, 0.975);
      steel.face([V(n[i], -0.08), V(n[j], -0.08), V(oi[j], rim - 0.12), V(oi[i], rim - 0.12)], [mx, -40, mz]);
    }
    // The broken ends, looking away from the side kept.
    for (const [v, other] of [[i, (i + 7) % 8], [j, j]] as const) {
      if (!lost(other)) continue;
      g.face([V(n[v], 0), V(o[v], rim), V(o[v], height), V(n[v], height)], [o[v][0] - mx, 0, o[v][1] - mz]);
    }
    // A steel strut from the wall up under each of its four flats.
    if (i % 2 === 1) {
      const ux = mx / Math.hypot(mx, mz), uz = mz / Math.hypot(mx, mz);
      steel.beam([ux * (inner - 0.5), -7, uz * (inner - 0.5)], [ux * (outer - 6), 0.4, uz * (outer - 6)], 1.2, 1.6);
    }
  }
}

/** Sweep a closed pipe from one wall port to the other. The elbows,
 * coupling bands and collars all share rings, with no open joints. */
function servicePipe(g: Geo, run: ServicePipe, lod: number, cuts: Chunk[], paint: (tint: V3) => void) {
  const { port: [x, z], normal: [nx, nz], low, high, depth, radius: r } = run;
  // Drop a damaged run as a unit, including the buried ends. A break
  // between the ports must never leave a pipe suspended across the cut.
  const margin = 1.25 * r;
  const x1 = x + nx * depth, z1 = z + nz * depth;
  if (cuts.some(c => c.y1 > low - margin && c.y0 < high + margin &&
    c.x1 > Math.min(x, x1) - margin && c.x0 < Math.max(x, x1) + margin &&
    c.z1 > Math.min(z, z1) - margin && c.z0 < Math.max(z, z1) + margin)) return;

  const pale: V3 = [1.12, 1.1, 1.05], dark: V3 = [0.29, 0.3, 0.31], cast: V3 = [0.86, 0.85, 0.82];
  const sides = lod === 0 ? 8 : 6, steps = lod === 0 ? 4 : 2;
  let prev: V3[] | undefined;
  const ring = (out: number, y: number, tilt: number, radius: number, tint: V3) => {
    const section: V3[] = [];
    for (let i = 0; i < sides; i++) {
      const a = i * 2 * Math.PI / sides, u = radius * Math.cos(a), v = radius * Math.sin(a);
      const n = out - v * Math.sin(tilt);
      section.push([x + nx * n + nz * u, y + v * Math.cos(tilt), z + nz * n - nx * u]);
    }
    if (!prev) g.face(section, [-nx, 0, -nz]);
    else for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      g.face([prev[i], prev[j], section[j], section[i]]);
    }
    prev = section;
    paint(tint);
    return section;
  };
  const stand = depth - margin, bend = 1.69 * r, start = stand - bend;
  const turn = Math.PI / 2;
  ring(-r * 0.42, low, 0, r, dark);
  ring(start, low, 0, r, dark);
  for (let i = 1; i <= steps; i++) {
    const t = turn * i / steps;
    ring(start + bend * Math.sin(t), low + bend * (1 - Math.cos(t)), t, r, i === 1 ? cast : pale);
  }
  if (lod === 0) for (const t of [0.3, 0.7]) {
    const y = low + (high - low) * t;
    ring(stand, y - 0.74 * r, turn, r, cast);
    ring(stand, y - 0.38 * r, turn, r, dark);
    ring(stand, y - 0.27 * r, turn, margin, pale);
    ring(stand, y + 0.27 * r, turn, margin, pale);
    ring(stand, y + 0.38 * r, turn, r, cast);
    ring(stand, y + 0.74 * r, turn, r, dark);
  }
  ring(stand, high - bend, turn, r, cast);
  for (let i = 1; i <= steps; i++) {
    const t = turn * i / steps;
    ring(start + bend * Math.cos(t), high - bend * (1 - Math.sin(t)), turn + t, r, i === steps ? cast : pale);
  }
  g.face(ring(-r * 0.42, high, Math.PI, r, dark), [-nx, 0, -nz]);
  paint(dark);
}

type PanelLap = { start: number; end: number; axis: 0 | 2; edge: number; offset: number };

/** Panels shear back past the core. Move the outside planes together
 * across all pieces of a concave cutter, keeping partition planes fixed.
 * Recompute bounds since a raked plane can move a long way at the tip. */
function panelCutter(cut: Chunk, axis: 0 | 2, seed: number, amount: number) {
  const faces = cutterFaces(planesOf(cut).map(({ n, d, internal }) => {
    const r = rng(seedAt(seed, n));
    // If a blade runs almost parallel to the skin it can leave a long
    // unsupported needle. Break through the full thickness in that case.
    const loss = 0.08 + r() * 0.34 + 5.6 * n[axis] ** 8;
    return { n, d: internal ? d : d + amount * loss };
  }));
  const pts = faces.flatMap(f => f.points);
  const min = (i: number) => Math.min(...pts.map(p => p[i]));
  const max = (i: number) => Math.max(...pts.map(p => p[i]));
  return { cut: { x0: min(0), x1: max(0), y0: min(1), y1: max(1), z0: min(2), z1: max(2) }, faces };
}

/** A shared point belongs to just one fragment, even where two pieces
 * touch. Weight by corner angle so splitting a triangle doesn't bias the
 * highlight. Fade the contribution to zero at a 53 degree crease. */
function softenRubble(g: Geo, groups: Map<V3, number[]>) {
  const normal = (i: number): V3 => [g.n[i], g.n[i + 1], g.n[i + 2]];
  const position = (i: number): V3 => [g.p[i], g.p[i + 1], g.p[i + 2]];
  for (const [point, corners] of groups) {
    if (corners.length < 2) continue;
    const faces = corners.map(i => {
      const t = i - i % 9;
      const a = sub(position(t + (i + 3) % 9), point), b = sub(position(t + (i + 6) % 9), point);
      return { i, n: normal(i), angle: Math.atan2(Math.hypot(...cross(a, b)), dot(a, b)) };
    });
    for (const { i, n } of faces) {
      const sum: V3 = [0, 0, 0];
      for (const other of faces) {
        const w = other.angle * Math.min(1, (dot(n, other.n) - 0.6) * 4);
        if (w <= 0) continue;
        for (let j = 0; j < 3; j++) sum[j] += w * other.n[j];
      }
      // Leave a little of the original plane even on a weathered edge.
      const average = norm(sum);
      const soft = norm([n[0] + 4 * average[0], n[1] + 4 * average[1], n[2] + 4 * average[2]]);
      for (let j = 0; j < 3; j++) g.n[i + j] = soft[j];
    }
  }
}

/** Clip the structural parts and the architectural relief together. All
 * pieces use the same coordinate system and cutters, at every detail level. */
function blockGeometry(k: KindSpec, lod: number, debris: boolean) {
  // A grazing slice can leave a sub-millimetre cap that still closes
  // three visible faces. Preserve it after stitching the boundary.
  const g = new Geo(1e-10), colors: number[] = [], cuts = k.cuts ?? [];
  // One mix per building, from cool grey to a warmer limestone. Keep
  // the same batch in the broken edges and through every LOD change.
  const mix = rng(k.seed ^ 0xc571a9);
  const light = 0.83 + 0.29 * mix(), warmth = mix() - 0.5;
  const red = light * (1 + 0.185 * warmth), blue = light * (1 - 0.22 * warmth);
  const phaseU = 9 * mix(), phaseV = 9 * mix();
  const fracture: V3 = [0.49, 0.47, 0.45];
  const paint = (tint: V3) => {
    const r = red * tint[0], green = light * tint[1], b = blue * tint[2];
    while (colors.length < g.p.length) {
      const uv = colors.length / 3 * 2;
      g.uv[uv] += phaseU;
      g.uv[uv + 1] += phaseV;
      colors.push(r, green, b);
    }
  };
  const cutters = cuts.map(c => ({ cut: c, faces: cutterFaces(planesOf(c)) }));
  // One merged mesh. Record the painted ranges as they are emitted,
  // leaving uncut models and the distant LOD with no extra attribute.
  const marks: { from: number; to: number; amount: number; fade?: number }[] = [];
  const scars: { from: number; distance: number[] }[] = [];
  const rounded = new Map<V3, number[]>();
  const brush = (pts: V3[], n: V3, tint: V3, wash?: (x: number, y: number, z: number) => V3, amount = -0.55, fade?: number, smooth = false) => {
    const from = g.p.length / 3;
    const corners: V3[] | undefined = smooth ? [] : undefined;
    g.face(pts, n, corners);
    corners?.forEach((q, i) => {
      const group = rounded.get(q);
      if (group) group.push((from + i) * 3);
      else rounded.set(q, [(from + i) * 3]);
    });
    if (lod < 2 && amount) {
      const last = marks[marks.length - 1];
      if (last?.to === from && last.amount === amount && last.fade === fade) last.to = g.p.length / 3;
      else marks.push({ from, to: g.p.length / 3, amount, fade });
    }
    const horizontal = Math.hypot(n[0], n[2]) || 1;
    const tile = fade !== undefined ? undefined : amount > 0 ? 2.7 : 6.5;
    while (colors.length < g.p.length) {
      const i = colors.length, j = i / 3 * 2;
      const x = g.p[i], y = g.p[i + 1], z = g.p[i + 2];
      const colour = wash ? wash(x, y, z) : tint;
      colors.push(red * colour[0], light * colour[1], blue * colour[2]);
      // Project a single continuous coat over the entire bank of fines.
      const level = Math.abs(n[1]) > 0.7;
      // Project adjacent bevels on the same axis, so a highlight
      // crossing between them follows a single patch of aggregate.
      const side = smooth ? (Math.abs(n[2]) > Math.abs(n[0]) ? x : z) : (x * n[2] - z * n[0]) / horizontal;
      const u = level ? x : side, v = level ? z : y;
      [g.uv[j], g.uv[j + 1]] = rubbleUV(u, v, tile);
    }
  };
  const finish = k.destruction ?? DEFAULT_DESTRUCTION;
  const damage = debris && cuts.length ? new RuinDebris(k, lod, brush,
    (a, b, width, depth, tint) => { g.beam(a, b, width, depth); paint(tint); }, planesOf) : undefined;
  const edges = damage && finish.edges && lod < 2 ? new RuinEdges(damage.seed, finish.edges, lod) : undefined;
  const panels = (axis: 0 | 2) => damage && edges && !lod
    ? cuts.map(c => panelCutter(c, axis, damage.seed, finish.edges)) : cutters;
  const sides = panels(0), ends = panels(2);
  // Two pours can share an entire cap, as at the bend in a vent.
  // A sample on the dark side can catch the sunlit cap inside the
  // joint. Record both faces for the exterior draws only. Keep the
  // closed solids for contacts, baking and section cuts.
  const buried: number[] = [];
  const laps: PanelLap[] = [];
  let top: { ring: P2[]; y: number; start: number; end: number } | undefined;
  const pour = (lower: P2[], y0: number, y1: number, tint: V3, upper = lower, lap = 0, panel = false) => {
    if (y1 - y0 < 1e-5) return;
    const blades = !panel ? cutters : lower[0][0] === lower[1][0] ? sides : ends;
    const active = blades.filter(({ cut: c }) => c.y0 < y1 && c.y1 > y0 &&
      ![0, 1].some(axis => {
        const l = axis ? c.z0 : c.x0, h = axis ? c.z1 : c.x1;
        return (lower.every(p => p[axis] <= l) && upper.every(p => p[axis] <= l))
          || (lower.every(p => p[axis] >= h) && upper.every(p => p[axis] >= h));
      }));
    if (!active.length) {
      const previous = top;
      const first = g.p.length / 3;
      if (upper === lower) g.sides(lower, y0, y1);
      else g.frustum(lower, y0, upper, y1);
      const base = g.p.length / 3;
      g.cap(lower, y0, false);
      const start = g.p.length / 3;
      if (previous && previous.y === y0 && previous.ring.length === lower.length
          && previous.end - previous.start === start - base && start > base
          && lower.every(([x, z], i) => previous.ring[i][0] === x && previous.ring[i][1] === z)) {
        buried.push(previous.start, previous.end, base, start);
      }
      g.cap(upper, y1, true);
      top = { ring: upper, y: y1, start, end: g.p.length / 3 };
      if (lap && !cuts.length) {
        const axis = lower[0][0] === lower[1][0] ? 1 : 0;
        const edge = Math.fround(lower[lap > 0 ? 1 : 0][axis]);
        const offset = lap * Math.sign(lower[1][axis] - lower[0][axis]);
        laps.push({ start: first, end: top.end, axis: axis ? 2 : 0, edge, offset });
      }
      if (damage && cuts.some(c => Math.abs(c.y0 - y1) < 1e-5)) damage.floor(upper.map(([x, z]) => [x, y1, z]));
      paint(tint);
      return;
    }
    top = undefined;
    const solid = frustumOf(lower, y0, upper, y1);
    const faces = cutPour(solid, active.map(c => c.faces), panel);
    // Record whole spans before carving their edges. Subdividing an
    // arris must not turn one broken storey into dozens of tiny bays.
    if (damage && !panel) for (const { pts, n, broken } of faces) {
      if (n[1] > 0.999999) damage.floor(pts);
      else if (broken) damage.fracture(pts, n);
    }
    const draw = ({ pts, n, broken, wear }: Surface) => {
      if (broken && damage) {
        if (wear === 'split') brush(pts, n, [0.082, 0.084, 0.087], undefined, -0.42);
        else if (wear === 'chip') brush(pts, n, n[1] > 0.24 ? [0.69, 0.65, 0.57] : [0.35, 0.33, 0.31], undefined, 0.72);
        else brush(pts, n, n[1] < -0.25 ? [0.23, 0.23, 0.24] : fracture, undefined, n[1] > 0.999999 ? 0.23 : 0.48);
        return;
      }
      if (edges && !lod && pts.some(p => edges.distance(n, p) < 7)) {
        // A reversed fan or skipped collinear triangle changes the
        // corner order. Interpolate on the actual emitted triangles.
        const from = g.p.length / 3, corners: V3[] = [];
        g.face(pts, n, corners);
        scars.push({ from, distance: corners.map(p => edges.distance(n, p)) });
      } else g.face(pts, n);
      paint(broken ? fracture : tint);
    };
    if (edges) edges.collect(faces, panel ? solid[2]?.n : undefined, draw);
    else faces.forEach(draw);
  };
  // Batch the service hardware into the wall and its collision mesh.
  // Mark the enamel so the surface shader can skip the masonry finish.
  const hardware: [number, number][] = [];
  const metal = (part: ServicePipe | Equipment) => {
    const from = g.p.length / 3;
    if ('port' in part) servicePipe(g, part, lod, cuts, paint);
    else drawEquipment(part, part.normal[0] ? sides : ends, (points, tint) => {
      g.face(points);
      paint(tint);
    });
    if (g.p.length / 3 > from) hardware.push([from, g.p.length / 3]);
  };
  const blocks = k.blocks!;
  blocks.forEach((b, i) => {
    const exposed = lod === 0 && k.decks.some(deck => Math.abs(deck.y - b.y1) < 1e-6);
    // The housing is offered before its connections. If the housing
    // cannot be installed, none of its fittings have a mounting wall.
    let missingHousing = false;
    detailBlock(b, k.seed + i * 7919, lod, exposed ? roofSurface(b, pour) : pour, metal, unit => {
      if (missingHousing) return;
      if (blocks.some(other => other !== b && blockedBy(unit, other))) {
        if (b.ports && unit.kind === b.face) missingHousing = true;
      } else metal(unit);
    });
  });
  edges?.finish();
  const structure = g.p.length / 3;
  const solid = damage?.finish(() => g.p.length / 3, edges?.triangles ?? 0);
  softenRubble(g, rounded);
  const geometry = g.geometry();
  if (buried.length) geometry.userData.buriedCaps = buried;
  if (laps.length) geometry.userData.panelLaps = laps;
  if (hardware.length) {
    const mask = new Uint8Array(g.p.length / 3);
    for (const [from, to] of hardware) mask.fill(1, from, to);
    geometry.setAttribute('servicePipe', new THREE.BufferAttribute(mask, 1));
  }
  if (marks.length || scars.length) {
    const weights = new Uint8Array(g.p.length / 3 * 2);
    for (const { from, to, amount, fade } of marks) {
      for (let i = from; i < to; i++) {
        const weight = fade !== undefined && g.p[i * 3 + 1] <= fade ? 0.23 : Math.abs(amount);
        weights[i * 2 + (amount > 0 ? 0 : 1)] = Math.round(weight * 255);
        // Let fissures show through the coarser wall aggregate.
        if (amount > 0 && fade === undefined && Math.abs(g.n[i * 3 + 1]) < 0.75) {
          weights[i * 2 + 1] = Math.round((1 - weight) * 210);
        }
      }
    }
    // Rubble weights sum to at most one. On intact plaster near a cut
    // the upper half of each byte instead carries strength and metres.
    for (const { from, distance } of scars) {
      for (let i = 0; i < distance.length; i++) {
        weights[(from + i) * 2] = 130 + Math.round(125 * finish.edges);
        weights[(from + i) * 2 + 1] = 130 + Math.round(125 * distance[i] / 32);
      }
    }
    geometry.setAttribute('rubble', new THREE.BufferAttribute(weights, 2, true));
  }
  if (damage) {
    geometry.userData.structureVertices = structure;
    geometry.userData.solidVertices = solid;
  }
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geometry;
}

export function kindGeometry(k: KindSpec, lod: number, debris = true) {
  const g = new Geo(), bars = new Geo();
  switch (k.role) {
    case 'body': body(g, bars, k, lod); break;
    case 'breach':
      g.prisms = [];
      g.hulls = [];
      body(g, bars, k, lod);
      // (What was a tower's top: its roof, to be cut with the rest.)
      if (k.roofed) for (const s of bodySolids(k.system, k.plan, k.size[0], k.size[2])) if (Math.abs(s.y1 - BODY_HEIGHT) < 0.01) g.cap(s.poly as P2[], s.y1, true);
      solidCut(g, bars, k, lod);
      break;
    case 'lobby': lobby(g, bars, k, lod); break;
    case 'cap': cap(g, bars, k, lod); break;
    case 'crown': crown(g, bars, k, lod); break;
    case 'broken': broken(g, bars, k, lod); break;
    case 'bridge': bridge(g, bars, k); break;
    case 'ring': ring(g, bars, k, lod); break;
    case 'span': span(g, bars, k, lod); if (k.cuts) solidCut(g, bars, k, lod); break;
    case 'buttress': case 'corbel': buttress(g, bars, k, lod); break;
    case 'taper': taper(g, bars, k, lod); break;
    case 'launch':
      if (k.blocks) return { building: blockGeometry(k, lod, false), rebar: null };
      launch(g, k, lod);
      break;
    case 'block': return { building: blockGeometry(k, lod, debris), rebar: null };
  }
  // One material: what was steel (the backs of recesses, struts, the insides of breaks) is concrete like the
  // rest, part of the one mesh.
  append(g, bars);
  g.distinct();
  return { building: g.geometry(), rebar: null as THREE.BufferGeometry | null };
}

/**
 * The kit's two textures: the pack's concrete, and its rusted steel toned down to a dark gunmetal (steel.webp, and
 * its painted version beside the pack's). Named as the pack names its maps, so city.ts finds the painted ones.
 */
export async function loadKitTextures(base: string) {
  const load = async (file: string, name: string) => {
    const t = await new THREE.TextureLoader().loadAsync(base + file);
    t.name = name;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = false;
    return t;
  };
  const [walls, steel] = await Promise.all([load('walls.webp', 'TileFBX_BWalls_BaseColor.png'), load('steel.webp', 'TileFBX_Steel_BaseColor.png')]);
  return { walls, steel };
}

/** Geo.face emits a triangle fan with separate corners for physics and
 * painting. In the render copy, reuse the two corners shared with the
 * previous triangle only when every attribute matches, including rubble. */
export function indexedRuin(source: THREE.BufferGeometry, exteriorOnly = false) {
  const attributes = Object.entries(source.attributes) as [string, THREE.BufferAttribute][];
  const n = source.attributes.position.count;
  const index = n < 65535 ? new Uint16Array(n) : new Uint32Array(n);
  const from = new Uint32Array(n);
  const same = (a: number, b: number) => {
    for (const [, { array, itemSize }] of attributes) {
      for (let k = 0; k < itemSize; k++) if (array[a * itemSize + k] !== array[b * itemSize + k]) return false;
    }
    return true;
  };
  let count = 0;
  for (let i = 0; i < n; i++) {
    const previous = i % 3 === 0 ? i - 3 : i - 2;
    if (i >= 3 && i % 3 !== 2 && same(i, previous)) index[i] = index[previous];
    else {
      index[i] = count;
      from[count++] = i;
    }
  }
  // The ranges follow the original triangle order. Compact only the
  // draw indices so all surviving vertices keep their paint and creases.
  let drawCount = n;
  const buried: number[] | undefined = source.userData.buriedCaps;
  if (exteriorOnly && buried) {
    let read = 0, write = 0;
    for (let i = 0; i < buried.length; i += 2) {
      index.copyWithin(write, read, buried[i]);
      write += buried[i] - read;
      read = buried[i + 1];
    }
    index.copyWithin(write, read);
    drawCount = write + n - read;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(index.subarray(0, drawCount), 1));
  for (const [name, { array, itemSize, normalized }] of attributes) {
    const packed = new (array.constructor as THREE.TypedArrayConstructor)(count * itemSize);
    for (let i = 0, j = 0; i < count; i++) {
      const start = from[i] * itemSize;
      for (let k = 0; k < itemSize; k++) packed[j++] = array[start + k];
    }
    geometry.setAttribute(name, new THREE.BufferAttribute(packed, itemSize, normalized));
  }
  // At a flush joint, multisampling can pick up the side of a panel
  // through the dark face of its spine. Move the entire outer edge,
  // including its caps and sloping shoulder. The packed source indices
  // and the ranges are both in pour order.
  const laps: PanelLap[] | undefined = source.userData.panelLaps;
  if (exteriorOnly && laps) {
    const p = geometry.attributes.position.array;
    let i = 0;
    for (const { start, end, axis, edge, offset } of laps) {
      while (i < count && from[i] < start) i++;
      for (; i < count && from[i] < end; i++) {
        const j = 3 * i + axis;
        if (p[j] === edge) p[j] += offset;
      }
    }
  }
  geometry.boundingBox = source.boundingBox?.clone() ?? null;
  geometry.boundingSphere = source.boundingSphere?.clone() ?? null;
  return geometry;
}

/** Every kind's meshes in one group, laid out as a baked pack's file is. */
export function buildRuinKit(kinds: KindSpec[], textures: { walls: THREE.Texture; steel: THREE.Texture }) {
  const group = new THREE.Group();
  const walls = new THREE.MeshStandardMaterial({ map: textures.walls, roughness: 1, metalness: 0 });
  const tinted = walls.clone();
  tinted.vertexColors = true;
  const steel = new THREE.MeshStandardMaterial({ map: textures.steel, roughness: 1, metalness: 0 });
  for (const k of kinds) for (let lod = 0; lod < 3; lod++) {
    const { building, rebar } = kindGeometry(k, lod);
    const mesh = new THREE.Mesh(building, building.hasAttribute('color') ? tinted : walls);
    mesh.name = `b${k.id}_building_lod${lod}`;
    group.add(mesh);
    if (rebar) {
      const bars = new THREE.Mesh(rebar, steel);
      bars.name = `b${k.id}_rebar_lod${lod}`;
      group.add(bars);
    }
  }
  return group;
}
