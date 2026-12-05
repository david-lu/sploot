/**
 * The character's lines as strokes: polylines on the mesh, found each frame
 * on the CPU, drawn as ribbons on the GPU.
 *
 * The lines are the mesh's contours, where its surface turns from facing
 * the camera to facing away. Each vertex gets g = n · (eye − p), skinned,
 * and the contour runs through every triangle whose corners differ in
 * sign, crossing each of its edges where g is zero (an interpolated
 * contour, as in Hertzmann and Zorin's "Illustrating smooth surfaces",
 * 2000). Neighbouring triangles share those crossings, so they chain into
 * smooth polylines that move with the body instead of jumping from one
 * triangle edge to the next. Creases, optionally, are the mesh's edges
 * that fold sharply in the bind pose, where they face the camera.
 *
 * Each polyline is drawn as a ribbon of quads, widened on the picture. The
 * vertex shader checks every point against the figure's depth (drawn once
 * a frame, see SkinnedLayer): hidden points are dropped, and a contour is
 * kept only where more of the figure is behind it, well back (an arm over
 * the coat), never where the scene is (no outline round the figure). The
 * width swells and thins with pressure, tapers at the ends, and the path
 * wobbles; both are noise anchored to the body, so they move with it and
 * don't swim. The fragment shader paints the ribbon with a brush.
 */
import type { SkinnedModel } from './rig';

/** The brushes a stroke can be drawn with. */
export const BRUSHES = ['pencil', 'ink', 'brush', 'charcoal', 'marker'] as const;
export type Brush = (typeof BRUSHES)[number];
/** How much each brush's width varies with pressure. */
const PRESSURE: Record<Brush, number> = { pencil: 0.5, ink: 0.75, brush: 0.9, charcoal: 0.4, marker: 0 };

/** Floats per stroke vertex: pos 3, prev 3, next 3, normal 3, bind 3, uv 2, texture 1, colour 3, (side, s, length, kind) 4. */
const STRIDE = 25;
/** Floats per point found: pos 3, normal 3, bind 3, uv 2, texture 1, colour 3. */
const PT = 15;

/** The contours and creases of a skinned model, found each frame. */
export class Contours {
  private n = 0;
  private bind: Float32Array;
  private bnorm: Float32Array;
  private bones: Uint16Array;
  private weights: Float32Array;
  /** For each welded vertex, one of the model's vertices at it (for its uv, colour, texture). */
  private rep: Uint32Array;
  /** Welded corners and the model's own corners, per triangle. */
  private tris: Uint32Array;
  private orig: Uint32Array;
  /** Each triangle's three edges: (c0 c1), (c1 c2), (c2 c0). */
  private triEdge: Uint32Array;
  private edgeV: Uint32Array;
  /** The (first two) triangles on each edge (-1: none). */
  private edgeT: Int32Array;
  /** How sharply the faces either side of each edge fold in the bind pose: the cosine between their normals (-2: an open edge). */
  private edgeCos: Float32Array;
  private height = 1;
  private model: SkinnedModel;

  // This frame's skinned positions, normals and g.
  private P: Float32Array;
  private N: Float32Array;
  private g: Float32Array;
  private front: Uint8Array;
  // Crossings: each edge's point this frame (-1: none), and each point's two neighbours.
  private cross: Int32Array;
  private touched: number[] = [];
  private pts = new Float32Array(0);
  private nb = new Int32Array(0);
  private ptCount = 0;
  private atVertex: Int32Array;
  private creaseList: number[] = [];
  private creaseCos = NaN;

  /** This frame's stroke vertices and triangles (see draw). */
  verts = new Float32Array(0);
  index = new Uint32Array(0);
  vertCount = 0;
  indexCount = 0;

  constructor(m: SkinnedModel) {
    this.model = m;
    const nv = m.positions.length / 3;
    let lo = Infinity, hi = -Infinity;
    for (let i = 1; i < m.positions.length; i += 3) { lo = Math.min(lo, m.positions[i]); hi = Math.max(hi, m.positions[i]); }
    this.height = hi > lo ? hi - lo : 1;
    // Weld the vertices split at uv seams (same place, same normal), so the
    // contour runs across them. (Not those with the same place but another
    // normal: a hard edge, or a card's two sides.)
    const q = this.height * 1e-4;
    const key = new Map<string, number>();
    const weld = new Uint32Array(nv);
    const rep: number[] = [];
    for (let i = 0; i < nv; i++) {
      const p = m.positions, n = m.normals;
      const k = `${Math.round(p[i * 3] / q)},${Math.round(p[i * 3 + 1] / q)},${Math.round(p[i * 3 + 2] / q)},` +
        `${Math.round(n[i * 3] * 4)},${Math.round(n[i * 3 + 1] * 4)},${Math.round(n[i * 3 + 2] * 4)}`;
      let w = key.get(k);
      if (w === undefined) { w = rep.length; key.set(k, w); rep.push(i); }
      weld[i] = w;
    }
    const n = (this.n = rep.length);
    this.rep = Uint32Array.from(rep);
    this.bind = new Float32Array(n * 3);
    this.bnorm = new Float32Array(n * 3);
    this.bones = new Uint16Array(n * 4);
    this.weights = new Float32Array(n * 4);
    rep.forEach((v, i) => {
      this.bind.set(m.positions.subarray(v * 3, v * 3 + 3), i * 3);
      this.bnorm.set(m.normals.subarray(v * 3, v * 3 + 3), i * 3);
      this.bones.set(m.bones.subarray(v * 4, v * 4 + 4), i * 4);
      this.weights.set(m.weights.subarray(v * 4, v * 4 + 4), i * 4);
    });
    // Triangles (dropping those welded flat) and their edges.
    const tris: number[] = [], orig: number[] = [];
    for (let t = 0; t < m.indices.length; t += 3) {
      const a = weld[m.indices[t]], b = weld[m.indices[t + 1]], c = weld[m.indices[t + 2]];
      if (a === b || b === c || c === a) continue;
      tris.push(a, b, c);
      orig.push(m.indices[t], m.indices[t + 1], m.indices[t + 2]);
    }
    this.tris = Uint32Array.from(tris);
    this.orig = Uint32Array.from(orig);
    const T = tris.length / 3;
    const edges = new Map<number, number>();
    const edgeV: number[] = [], edgeT: number[] = [];
    this.triEdge = new Uint32Array(T * 3);
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < 3; k++) {
        const a = tris[t * 3 + k], b = tris[t * 3 + ((k + 1) % 3)];
        const id = a < b ? a * n + b : b * n + a;
        let e = edges.get(id);
        if (e === undefined) { e = edgeV.length / 2; edges.set(id, e); edgeV.push(Math.min(a, b), Math.max(a, b)); edgeT.push(t, -1); }
        else if (edgeT[e * 2 + 1] < 0) edgeT[e * 2 + 1] = t;
        this.triEdge[t * 3 + k] = e;
      }
    }
    this.edgeV = Uint32Array.from(edgeV);
    this.edgeT = Int32Array.from(edgeT);
    const E = edgeV.length / 2;
    // Each edge's fold, from the bind pose's face normals.
    const fn = new Float32Array(T * 3);
    const b = this.bind;
    for (let t = 0; t < T; t++) {
      const [x, y, z] = faceNormal(b, tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
      fn[t * 3] = x; fn[t * 3 + 1] = y; fn[t * 3 + 2] = z;
    }
    this.edgeCos = new Float32Array(E);
    for (let e = 0; e < E; e++) {
      const t0 = edgeT[e * 2], t1 = edgeT[e * 2 + 1];
      this.edgeCos[e] = t1 < 0 ? -2 : fn[t0 * 3] * fn[t1 * 3] + fn[t0 * 3 + 1] * fn[t1 * 3 + 1] + fn[t0 * 3 + 2] * fn[t1 * 3 + 2];
    }
    this.P = new Float32Array(n * 3);
    this.N = new Float32Array(n * 3);
    this.g = new Float32Array(n);
    this.front = new Uint8Array(T);
    this.cross = new Int32Array(E).fill(-1);
    this.atVertex = new Int32Array(n).fill(-1);
  }

  /**
   * This frame's strokes, from the skinning matrices (16 a slot, model
   * space) and the eye (model space): fills verts and index. Creases where
   * the faces either side fold by more than the angle whose cosine is
   * creaseCos (NaN: none).
   */
  update(joints: Float32Array, eye: ArrayLike<number>, creaseCos: number) {
    const { n, bind, bnorm, bones, weights, P, N, g } = this;
    const [ex, ey, ez] = [eye[0], eye[1], eye[2]];
    // Skin each welded vertex (as the vertex shader does).
    for (let i = 0; i < n; i++) {
      let px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0;
      const bx = bind[i * 3], by = bind[i * 3 + 1], bz = bind[i * 3 + 2];
      const ax = bnorm[i * 3], ay = bnorm[i * 3 + 1], az = bnorm[i * 3 + 2];
      for (let k = 0; k < 4; k++) {
        const w = weights[i * 4 + k];
        if (w <= 0) continue;
        const o = bones[i * 4 + k] * 16;
        const j = joints;
        px += w * (j[o] * bx + j[o + 4] * by + j[o + 8] * bz + j[o + 12]);
        py += w * (j[o + 1] * bx + j[o + 5] * by + j[o + 9] * bz + j[o + 13]);
        pz += w * (j[o + 2] * bx + j[o + 6] * by + j[o + 10] * bz + j[o + 14]);
        nx += w * (j[o] * ax + j[o + 4] * ay + j[o + 8] * az);
        ny += w * (j[o + 1] * ax + j[o + 5] * ay + j[o + 9] * az);
        nz += w * (j[o + 2] * ax + j[o + 6] * ay + j[o + 10] * az);
      }
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      P[i * 3] = px; P[i * 3 + 1] = py; P[i * 3 + 2] = pz;
      N[i * 3] = nx; N[i * 3 + 1] = ny; N[i * 3 + 2] = nz;
      const vx = ex - px, vy = ey - py, vz = ez - pz, vl = Math.hypot(vx, vy, vz) || 1;
      g[i] = (nx * vx + ny * vy + nz * vz) / vl;
    }
    this.ptCount = 0;
    for (const e of this.touched) this.cross[e] = -1;
    this.touched.length = 0;
    this.vertCount = 0;
    this.indexCount = 0;

    // Contours: each triangle whose corners differ in sign, from one zero
    // crossing on its edges to the other.
    const { tris, triEdge } = this;
    const T = tris.length / 3;
    const first = this.ptCount;
    for (let t = 0; t < T; t++) {
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const sa = g[a] > 0, sb = g[b] > 0, sc = g[c] > 0;
      if (sa === sb && sb === sc) continue;
      let p0 = -1, p1 = -1;
      for (let k = 0; k < 3; k++) {
        const s0 = k === 0 ? sa : k === 1 ? sb : sc, s1 = k === 0 ? sb : k === 1 ? sc : sa;
        if (s0 === s1) continue;
        const p = this.crossing(triEdge[t * 3 + k], t, k);
        if (p0 < 0) p0 = p; else p1 = p;
      }
      if (p0 >= 0 && p1 >= 0) this.link(p0, p1);
    }
    this.emitChains(first, 0);

    // Creases: edges folding sharply, where either face faces the camera.
    if (Number.isFinite(creaseCos)) {
      if (creaseCos !== this.creaseCos) {
        this.creaseCos = creaseCos;
        this.creaseList = [];
        for (let e = 0; e < this.edgeCos.length; e++) if (this.edgeCos[e] > -1.5 && this.edgeCos[e] < creaseCos) this.creaseList.push(e);
      }
      for (let t = 0; t < T; t++) {
        const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
        const [fx, fy, fz] = faceNormal(P, a, b, c);
        this.front[t] = fx * (ex - P[a * 3]) + fy * (ey - P[a * 3 + 1]) + fz * (ez - P[a * 3 + 2]) > 0 ? 1 : 0;
      }
      const start = this.ptCount;
      const used: number[] = [];
      for (const e of this.creaseList) {
        if (!this.front[this.edgeT[e * 2]] && !this.front[this.edgeT[e * 2 + 1]]) continue;
        const pts = [this.edgeV[e * 2], this.edgeV[e * 2 + 1]].map((v) => {
          if (this.atVertex[v] < 0) { this.atVertex[v] = this.vertexPoint(v); used.push(v); }
          return this.atVertex[v];
        });
        this.link(pts[0], pts[1]);
      }
      for (const v of used) this.atVertex[v] = -1;
      this.emitChains(start, 1);
    }
  }

  /** The point where g crosses zero on edge e (found from triangle t's side k), made once a frame. */
  private crossing(e: number, t: number, k: number) {
    if (this.cross[e] >= 0) return this.cross[e];
    const { tris, orig, g, P, N, bind, model: m } = this;
    const a = tris[t * 3 + k], b = tris[t * 3 + ((k + 1) % 3)];
    const oa = orig[t * 3 + k], ob = orig[t * 3 + ((k + 1) % 3)];
    const s = g[a] / (g[a] - g[b]);
    const i = this.newPoint();
    const o = i * PT, p = this.pts;
    for (let c = 0; c < 3; c++) {
      p[o + c] = P[a * 3 + c] + (P[b * 3 + c] - P[a * 3 + c]) * s;
      p[o + 3 + c] = N[a * 3 + c] + (N[b * 3 + c] - N[a * 3 + c]) * s;
      p[o + 6 + c] = bind[a * 3 + c] + (bind[b * 3 + c] - bind[a * 3 + c]) * s;
      p[o + 12 + c] = m.colors[oa * 3 + c] + (m.colors[ob * 3 + c] - m.colors[oa * 3 + c]) * s;
    }
    const uv = m.uvs;
    p[o + 9] = uv ? uv[oa * 2] + (uv[ob * 2] - uv[oa * 2]) * s : 0;
    p[o + 10] = uv ? uv[oa * 2 + 1] + (uv[ob * 2 + 1] - uv[oa * 2 + 1]) * s : 0;
    p[o + 11] = m.textureOf && m.textures?.length ? m.textureOf[oa] : -1;
    this.cross[e] = i;
    this.touched.push(e);
    return i;
  }

  /** A point at welded vertex v. */
  private vertexPoint(v: number) {
    const { P, N, bind, model: m } = this;
    const r = this.rep[v];
    const i = this.newPoint();
    const o = i * PT, p = this.pts;
    for (let c = 0; c < 3; c++) {
      p[o + c] = P[v * 3 + c];
      p[o + 3 + c] = N[v * 3 + c];
      p[o + 6 + c] = bind[v * 3 + c];
      p[o + 12 + c] = m.colors[r * 3 + c];
    }
    p[o + 9] = m.uvs ? m.uvs[r * 2] : 0;
    p[o + 10] = m.uvs ? m.uvs[r * 2 + 1] : 0;
    p[o + 11] = m.textureOf && m.textures?.length ? m.textureOf[r] : -1;
    return i;
  }

  private newPoint() {
    const i = this.ptCount++;
    if (this.pts.length < this.ptCount * PT) {
      const cap = Math.max(1024, this.ptCount * 2);
      const pts = new Float32Array(cap * PT); pts.set(this.pts); this.pts = pts;
      const nb = new Int32Array(cap * 2); nb.set(this.nb); this.nb = nb;
    }
    this.nb[i * 2] = this.nb[i * 2 + 1] = -1;
    return i;
  }

  /** Join two points (each keeps two neighbours; a third is dropped). */
  private link(a: number, b: number) {
    const nb = this.nb;
    if (nb[a * 2] < 0) nb[a * 2] = b; else if (nb[a * 2 + 1] < 0 && nb[a * 2] !== b) nb[a * 2 + 1] = b; else return;
    if (nb[b * 2] < 0) nb[b * 2] = a; else if (nb[b * 2 + 1] < 0 && nb[b * 2] !== a) nb[b * 2 + 1] = a;
  }

  /** Walk the points from `from` on into polylines, open ones from their ends first, then loops; and add them as strokes. */
  private emitChains(from: number, kind: number) {
    const to = this.ptCount, nb = this.nb;
    const seen = new Uint8Array(to - from);
    const chain: number[] = [];
    const walk = (start: number) => {
      chain.length = 0;
      let prev = -1, cur = start;
      while (cur >= 0 && !seen[cur - from]) {
        seen[cur - from] = 1;
        chain.push(cur);
        const a = nb[cur * 2], b = nb[cur * 2 + 1];
        const next = a >= 0 && a !== prev && !seen[a - from] ? a : b >= 0 && b !== prev && !seen[b - from] ? b : -1;
        prev = cur;
        cur = next;
      }
      const last = chain[chain.length - 1];
      const closed = chain.length > 2 && (nb[last * 2] === start || nb[last * 2 + 1] === start);
      this.addStroke(chain, closed, kind);
    };
    for (let i = from; i < to; i++) if (!seen[i - from] && (nb[i * 2] < 0 || nb[i * 2 + 1] < 0)) walk(i);
    for (let i = from; i < to; i++) if (!seen[i - from]) walk(i);
  }

  /** A polyline as a ribbon: two vertices a point (either side), two triangles a segment. */
  private addStroke(chain: number[], closed: boolean, kind: number) {
    const count = chain.length;
    if (count < 2) return;
    const p = this.pts;
    // Its length along the body, model units (tiny ones, specks, dropped).
    const s = new Float32Array(count + 1);
    for (let i = 1; i <= count; i++) {
      if (i === count && !closed) break;
      const a = chain[i - 1] * PT, b = chain[i % count] * PT;
      s[i] = s[i - 1] + Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
    }
    const length = closed ? s[count] : s[count - 1];
    if (length < this.height * 0.01) return;
    const pointsOut = closed ? count + 1 : count;
    this.reserve(this.vertCount + pointsOut * 2, this.indexCount + (pointsOut - 1) * 6);
    const v = this.verts, base = this.vertCount;
    for (let i = 0; i < pointsOut; i++) {
      const at = chain[i % count] * PT;
      const pi = closed ? chain[(i - 1 + count) % count] : chain[Math.max(i - 1, 0)];
      const ni = closed ? chain[(i + 1) % count] : chain[Math.min(i + 1, count - 1)];
      for (let side = 0; side < 2; side++) {
        const o = (base + i * 2 + side) * STRIDE;
        for (let c = 0; c < 3; c++) {
          v[o + c] = p[at + c];
          v[o + 3 + c] = p[pi * PT + c];
          v[o + 6 + c] = p[ni * PT + c];
          v[o + 9 + c] = p[at + 3 + c];
          v[o + 12 + c] = p[at + 6 + c];
          v[o + 18 + c] = p[at + 12 + c];
        }
        v[o + 15] = p[at + 9];
        v[o + 16] = p[at + 10];
        v[o + 17] = p[at + 11];
        v[o + 21] = side ? 1 : -1;
        v[o + 22] = s[i];
        v[o + 23] = closed ? -1 : length;
        v[o + 24] = kind;
      }
    }
    const ix = this.index;
    for (let i = 0; i < pointsOut - 1; i++) {
      const a = base + i * 2, k = this.indexCount;
      ix[k] = a; ix[k + 1] = a + 1; ix[k + 2] = a + 2;
      ix[k + 3] = a + 1; ix[k + 4] = a + 3; ix[k + 5] = a + 2;
      this.indexCount += 6;
    }
    this.vertCount += pointsOut * 2;
  }

  private reserve(verts: number, indices: number) {
    if (this.verts.length < verts * STRIDE) { const a = new Float32Array(verts * 2 * STRIDE); a.set(this.verts); this.verts = a; }
    if (this.index.length < indices) { const a = new Uint32Array(indices * 2); a.set(this.index); this.index = a; }
  }
}

function faceNormal(p: Float32Array, a: number, b: number, c: number): [number, number, number] {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
  const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
  const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

const NOISE = /* glsl */ `
uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x;
}
uint cellHash(ivec3 c) {
  return hash(uint(c.x) * 73856093u ^ uint(c.y) * 19349663u ^ uint(c.z) * 83492791u);
}
float fnoise(vec3 q) {
  ivec3 i = ivec3(floor(q));
  vec3 f = fract(q); f = f * f * (3.0 - 2.0 * f);
  float r[8];
  for (int k = 0; k < 8; k++) r[k] = float(cellHash(i + ivec3(k & 1, (k >> 1) & 1, k >> 2)) & 1023u) / 1023.0;
  return mix(mix(mix(r[0], r[1], f.x), mix(r[2], r[3], f.x), f.y),
             mix(mix(r[4], r[5], f.x), mix(r[6], r[7], f.x), f.y), f.z);
}`;

const strokeVert = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aPrev;
layout(location = 2) in vec3 aNext;
layout(location = 3) in vec3 aNrm;
layout(location = 4) in vec3 aBind;
layout(location = 5) in vec2 aUV;
layout(location = 6) in float aTex;
layout(location = 7) in vec3 aColor;
layout(location = 8) in vec4 aMisc;  // side (-1, 1), along it (model units), its length (-1: a loop), kind (0 contour, 1 crease)
uniform mat4 uModel, uView, uProj;
uniform vec4 uViewport;              // the target's pixels: x y w h
uniform highp sampler2D uEdges;      // the figure's view depth (0: not it) and normal
uniform float uSoft[8];
uniform vec4 uA;  // width px, gap (view units), wobble px, waves a model unit
uniform vec4 uB;  // px a model unit, taper px, boil seed, pressure
uniform float uTol;  // how far behind what's drawn there a point may be and still show (view units)
out vec2 vUV;
flat out float vTex;
out vec3 vColor;
out float vAcross;
out float vAlong;
out float vAlpha;
out float vHalf;
out float vPress;
${NOISE}
vec2 toPx(vec4 c) { return (c.xy / c.w * 0.5 + 0.5) * uViewport.zw + uViewport.xy; }
void main() {
  mat4 mv = uView * uModel;
  vec4 v = mv * vec4(aPos, 1.0);
  vec4 c = uProj * v;
  vUV = aUV; vTex = aTex; vColor = aColor;
  vAlpha = 0.0; vAcross = 0.0; vAlong = 0.0; vHalf = 0.0; vPress = 1.0;
  if (c.w <= 1e-4) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float depth = -v.z;
  vec2 s = toPx(c);
  // Across the stroke on the picture; and outward, off the surface (its normal, projected).
  vec2 t = toPx(uProj * mv * vec4(aNext, 1.0)) - toPx(uProj * mv * vec4(aPrev, 1.0));
  t = dot(t, t) > 1e-8 ? normalize(t) : vec2(1.0, 0.0);
  vec2 side = vec2(-t.y, t.x);
  vec3 nv = mat3(mv) * aNrm;
  vec2 out2 = toPx(uProj * (v + vec4(nv * depth * 0.01, 0.0))) - s;
  out2 = dot(out2, out2) > 1e-8 ? normalize(out2) : side;
  // Shown only if nothing of the figure is in front of it.
  ivec2 last = textureSize(uEdges, 0) - 1;
  vec4 here = texelFetch(uEdges, clamp(ivec2(s), ivec2(0), last), 0);
  float vis = here.r <= 0.0 || here.r > depth - uTol ? 1.0 : 0.0;
  // A contour, only where the figure is beside it, outward, well behind
  // it (an arm over the coat); not where the scene is.
  float line = 1.0;
  if (aMisc.w < 0.5) {
    line = 0.0;
    for (int k = 0; k < 3; k++) {
      vec4 nb = texelFetch(uEdges, clamp(ivec2(s + out2 * (1.5 + uA.x * 0.5 * float(k))), ivec2(0), last), 0);
      if (nb.r > 0.0) line = max(line, smoothstep(uA.y, uA.y * 1.5 + 1e-4, nb.r - depth));
    }
  }
  float soft = aTex >= 0.0 ? uSoft[int(aTex + 0.5)] : 0.0;
  // Pressure and wobble: noise on the body (moving with it), reseeded at each step while the strokes are animated.
  vec3 q = aBind * uA.w + uB.z * vec3(3.7, 1.3, 2.9);
  float press = mix(1.0, 0.4 + 1.2 * fnoise(q * 0.7 + 31.0), uB.w);
  float sPx = aMisc.y * uB.x, lPx = aMisc.z * uB.x;
  float taper = aMisc.z > 0.0 ? smoothstep(0.0, 1.0, clamp(min(sPx, lPx - sPx) / max(uB.y, 1e-3), 0.0, 1.0)) : 1.0;
  float w = uA.x * press * mix(0.2, 1.0, taper) * mix(1.0, 0.5, soft);
  float wob = uA.z * (fnoise(q + 7.0) * 2.0 - 1.0);
  float halfw = 0.5 * w + 1.0;  // (a pixel more, for the edge's antialiasing)
  vec2 p = s + side * (wob + aMisc.x * halfw);
  vAcross = aMisc.x * halfw / max(0.5 * w, 1e-3);
  vHalf = 0.5 * w;
  vAlong = sPx;
  vPress = press;
  vAlpha = vis * line * mix(1.0, 0.55, soft);
  gl_Position = vec4(((p - uViewport.xy) / uViewport.zw * 2.0 - 1.0) * c.w, c.z, c.w);
}`;

const strokeFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 vUV;
flat in float vTex;
in vec3 vColor;
in float vAcross;
in float vAlong;
in float vAlpha;
in float vHalf;
in float vPress;
uniform highp sampler2DArray uTextures;
uniform bool uHasTex;
uniform bool uUseTex;
uniform float uCutoff[8];
uniform int uBrush;
uniform float uDarken;
out vec4 o;
${NOISE}
void main() {
  if (vAlpha <= 0.002) discard;
  // The surface's colour, darker; none where its texture is cut away (hair cards).
  vec3 col = vColor;
  if (uHasTex && vTex >= 0.0) {
    vec4 t = textureLod(uTextures, vec3(vUV, vTex), 1.0);
    if (t.a < uCutoff[int(vTex + 0.5)]) discard;
    if (uUseTex) col *= t.rgb;
  }
  float inside = (1.0 - abs(vAcross)) * vHalf;  // pixels in from the stroke's edge
  vec2 px = gl_FragCoord.xy;
  float cov;
  if (uBrush == 0) {
    // Pencil: graphite caught on the paper's tooth (a coarse, slanted grain
    // on the picture), its edges ragged where the lead wanders, and gaps
    // where it skips over the paper.
    vec2 slant = vec2(px.x * 0.94 + px.y * 0.34, px.y * 0.94 - px.x * 0.34);
    float tooth = 0.55 * fnoise(vec3(slant * vec2(0.7, 0.16), 3.0)) + 0.3 * fnoise(vec3(px * 0.45, 9.0)) + 0.15 * fnoise(vec3(px * 1.3, 4.0));
    float side = vAcross > 0.0 ? 1.0 : -1.0;
    float frayed = inside - vHalf * 0.8 * fnoise(vec3(vAlong * 0.3, side * 5.0, 21.0)) - 0.6 * fnoise(vec3(vAlong * 1.1, side * 3.0, 17.0));
    float body = clamp(frayed / max(vHalf * 0.5, 0.75), 0.0, 1.0);
    float skip = smoothstep(0.25, 0.5, fnoise(vec3(vAlong * 0.05, 1.0, 23.0)));
    cov = smoothstep(tooth - 0.05, tooth + 0.05, body * 0.8) * (0.45 + 0.55 * tooth) * mix(0.35, 1.0, skip);
  } else if (uBrush == 1) {
    // Ink: solid, crisp.
    cov = clamp(inside + 0.5, 0.0, 1.0);
  } else if (uBrush == 2) {
    // A dry brush: ragged edges, bristles dragging gaps along it, drier where it's light.
    float rag = inside - 1.2 * fnoise(vec3(vAlong * 0.25, vAcross * 2.0, 7.0));
    float hair = fnoise(vec3(vAcross * max(vHalf, 1.0) * 0.7, vAlong * 0.012, 5.0));
    float dry = smoothstep(0.28, 0.42, hair + 0.25 * (vPress - 1.0));
    cov = clamp(rag + 0.5, 0.0, 1.0) * mix(0.15, 1.0, dry);
  } else if (uBrush == 3) {
    // Charcoal: soft-edged, broken by a coarse grain.
    float grain = 0.55 * fnoise(vec3(px * 0.45, 11.0)) + 0.45 * fnoise(vec3(px * 1.3, 13.0));
    float body = smoothstep(-1.0, vHalf, inside);
    cov = smoothstep(grain - 0.2, grain + 0.2, body * 0.9) * 0.9;
  } else {
    // A marker: even, a little see-through.
    cov = clamp(inside + 0.5, 0.0, 1.0) * 0.7;
  }
  float a = cov * vAlpha;
  o = vec4(col * (1.0 - uDarken) * a, a);
}`;

/** How the strokes look (see SkinnedLayer.outline). */
export interface StrokeStyle {
  width: number;
  darken: number;
  gap: number;
  crease: number;
  brush: Brush;
  wobble: number;
  wave: number;
}

/** Draws a Contours' strokes into a texture the size of the target (premultiplied colour), for the figure to lay over itself. */
export class StrokeRenderer {
  private prog: WebGLProgram;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private vao: WebGLVertexArrayObject;
  private vb: WebGLBuffer;
  private ib: WebGLBuffer;
  tex: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private w = 0;
  private h = 0;

  constructor(private gl: WebGL2RenderingContext) {
    this.prog = linkProgram(gl, strokeVert, strokeFrag, 'stroke');
    for (const name of ['uModel', 'uView', 'uProj', 'uViewport', 'uEdges', 'uSoft', 'uA', 'uB', 'uTol', 'uTextures', 'uHasTex', 'uUseTex', 'uCutoff', 'uBrush', 'uDarken'])
      this.u[name] = gl.getUniformLocation(this.prog, name);
    this.vao = gl.createVertexArray()!;
    this.vb = gl.createBuffer()!;
    this.ib = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vb);
    const at = [[0, 3, 0], [1, 3, 3], [2, 3, 6], [3, 3, 9], [4, 3, 12], [5, 2, 15], [6, 1, 17], [7, 3, 18], [8, 4, 21]];
    for (const [loc, size, off] of at) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STRIDE * 4, off * 4);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ib);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /**
   * Draw the strokes (into this.tex, cleared first). The GL state is put
   * back after, except the program, the vertex array and texture units 1-2.
   */
  draw(c: Contours, o: {
    model: Float32Array; view: Float32Array; proj: Float32Array; viewport: Int32Array;
    edges: WebGLTexture; textures: WebGLTexture | null; cutoffs: Float32Array; softs: Float32Array; useTex: boolean;
    style: StrokeStyle; width: number; gap: number; tol: number; wobble: number; waves: number; pxPerUnit: number; seed: number;
  }) {
    const gl = this.gl, vp = o.viewport;
    const w = vp[0] + vp[2], h = vp[1] + vp[3];
    const fbo = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const blend = gl.isEnabled(gl.BLEND), depth = gl.isEnabled(gl.DEPTH_TEST);
    const bf = [gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA].map((p) => gl.getParameter(p) as number);
    if (!this.tex || this.w !== w || this.h !== h) {
      if (this.tex) gl.deleteTexture(this.tex);
      if (this.fbo) gl.deleteFramebuffer(this.fbo);
      this.tex = gl.createTexture()!;
      // (Made on unit 3, where the figure reads it, not 0: its joints are there.)
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.activeTexture(gl.TEXTURE0);
      this.fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
      this.w = w;
      this.h = h;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(vp[0], vp[1], vp[2], vp[3]);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (c.indexCount) {
      gl.useProgram(this.prog);
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vb);
      gl.bufferData(gl.ARRAY_BUFFER, c.verts.subarray(0, c.vertCount * STRIDE), gl.DYNAMIC_DRAW);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, c.index.subarray(0, c.indexCount), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      const u = this.u;
      gl.uniformMatrix4fv(u.uModel, false, o.model);
      gl.uniformMatrix4fv(u.uView, false, o.view);
      gl.uniformMatrix4fv(u.uProj, false, o.proj);
      gl.uniform4f(u.uViewport, vp[0], vp[1], vp[2], vp[3]);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, o.edges);
      gl.uniform1i(u.uEdges, 2);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, o.textures);
      gl.uniform1i(u.uTextures, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(u.uHasTex, o.textures ? 1 : 0);
      gl.uniform1i(u.uUseTex, o.useTex ? 1 : 0);
      gl.uniform1fv(u.uCutoff, o.cutoffs);
      gl.uniform1fv(u.uSoft, o.softs);
      const s = o.style;
      gl.uniform4f(u.uA, o.width, o.gap, o.wobble, o.waves);
      gl.uniform4f(u.uB, o.pxPerUnit, o.width * 6, o.seed, PRESSURE[s.brush] ?? 0.5);
      gl.uniform1f(u.uTol, o.tol);
      gl.uniform1i(u.uBrush, Math.max(0, BRUSHES.indexOf(s.brush)));
      gl.uniform1f(u.uDarken, Math.min(Math.max(s.darken, 0), 1));
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawElements(gl.TRIANGLES, c.indexCount, gl.UNSIGNED_INT, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.blendFuncSeparate(bf[0], bf[1], bf[2], bf[3]);
    if (!blend) gl.disable(gl.BLEND); else gl.enable(gl.BLEND);
    if (depth) gl.enable(gl.DEPTH_TEST);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.prog);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.vb);
    gl.deleteBuffer(this.ib);
    if (this.tex) gl.deleteTexture(this.tex);
    if (this.fbo) gl.deleteFramebuffer(this.fbo);
  }
}

export function linkProgram(gl: WebGL2RenderingContext, vs: string, fs: string, what: string) {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`monet: ${what} shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
    gl.deleteShader(s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`monet: ${what} program: ${gl.getProgramInfoLog(p)}`);
  return p;
}
