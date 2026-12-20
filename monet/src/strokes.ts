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
import { MAX_TEXTURES, type SkinnedModel } from './rig';
import { CharacterEffects, GRADE_GLSL } from './effects';

/** The brushes a stroke can be drawn with. */
export const BRUSHES = ['pencil', 'ink', 'brush', 'charcoal', 'marker'] as const;
export type Brush = (typeof BRUSHES)[number];
/** How much each brush's width varies with pressure. */
export const PRESSURE: Record<Brush, number> = { pencil: 0.5, ink: 0.75, brush: 0.9, charcoal: 0.4, marker: 0 };

/** Floats per stroke vertex: pos 3, prev 3, next 3, normal 3, bind 3, uv 2, texture 1, colour 3, (side, s, length, kind) 4. */
const STRIDE = 26;
/** Floats per point found: pos 3, normal 3, bind 3, uv 2, texture 1, colour 3. */
const PT = 16;

/** The contours and creases of a skinned model, found each frame. */
/**
 * Each vertex's part: which connected piece of the mesh it's on (the coat,
 * the top under it, each lock of hair), the triangles joined through
 * vertices at the same place (so a seam in the uvs, a hard edge or a card's
 * two sides don't split one). Its number, per vertex (the same for every
 * vertex of a part), made once a model.
 */
const partCache = new WeakMap<SkinnedModel, Float32Array>();
export function partsOf(m: SkinnedModel): Float32Array {
  let out = partCache.get(m);
  if (out) return out;
  const p = m.positions, nv = p.length / 3;
  let lo = Infinity, hi = -Infinity;
  for (let i = 1; i < p.length; i += 3) { lo = Math.min(lo, p[i]); hi = Math.max(hi, p[i]); }
  const q = (hi > lo ? hi - lo : 1) * 1e-4;
  const key = new Map<string, number>();
  const at = new Uint32Array(nv);
  for (let i = 0; i < nv; i++) {
    const k = `${Math.round(p[i * 3] / q)},${Math.round(p[i * 3 + 1] / q)},${Math.round(p[i * 3 + 2] / q)}`;
    let w = key.get(k);
    if (w === undefined) { w = key.size; key.set(k, w); }
    at[i] = w;
  }
  const up = new Int32Array(key.size).map((_, i) => i);
  const root = (a: number) => { while (up[a] !== a) { up[a] = up[up[a]]; a = up[a]; } return a; };
  const join = (a: number, b: number) => { a = root(a); b = root(b); if (a !== b) up[Math.max(a, b)] = Math.min(a, b); };
  const ix = m.indices;
  for (let t = 0; t < ix.length; t += 3) { join(at[ix[t]], at[ix[t + 1]]); join(at[ix[t + 1]], at[ix[t + 2]]); }
  const id = new Map<number, number>();
  out = new Float32Array(nv);
  for (let i = 0; i < nv; i++) {
    const r = root(at[i]);
    let n = id.get(r);
    if (n === undefined) { n = id.size; id.set(r, n); }
    out[i] = n;
  }
  partCache.set(m, out);
  return out;
}

/**
 * Reading the figure's depth image (see SkinnedLayer's edge pass): x its
 * view depth (0: not the figure), y z its normal's x y, and w the rest
 * packed: 8 times its part (see partsOf), 4 more on a soft material, and its
 * normal's z plus 2.
 */
export const EDGE_GLSL = /* glsl */ `
float edgePart(vec4 e) { return floor(e.w / 8.0); }
bool edgeSoft(vec4 e) { return e.w - 8.0 * floor(e.w / 8.0) > 4.0; }
float edgeNz(vec4 e) { float r = e.w - 8.0 * floor(e.w / 8.0); return r - (r > 4.0 ? 6.0 : 2.0); }
`;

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
  private part: Float32Array;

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
  private used: number[] = [];
  private chain: number[] = [];
  private seen = new Uint8Array(0);
  private lengths = new Float32Array(0);
  /** The edges with a triangle on one side only. */
  private borderList: Uint32Array;

  /** This frame's stroke vertices and triangles (see draw). */
  verts = new Float32Array(0);
  index = new Uint32Array(0);
  vertCount = 0;
  indexCount = 0;
  version = 0;

  constructor(m: SkinnedModel) {
    this.model = m;
    this.part = partsOf(m);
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
    // Borders: the edges of open sheets (a coat's hem, its cuffs and lapels), one triangle a side.
    const border: number[] = [];
    for (let e = 0; e < E; e++) if (edgeT[e * 2 + 1] < 0) border.push(e);
    this.borderList = Uint32Array.from(border);
  }

  /**
   * This frame's strokes, from the skinning matrices (16 a slot, model
   * space) and the eye (model space): fills verts and index. Creases where
   * the faces either side fold by more than the angle whose cosine is
   * creaseCos (NaN: none).
   */
  update(joints: Float32Array, eye: ArrayLike<number>, creaseCos: number) {
    this.version++;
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
      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      P[i * 3] = px; P[i * 3 + 1] = py; P[i * 3 + 2] = pz;
      N[i * 3] = nx; N[i * 3 + 1] = ny; N[i * 3 + 2] = nz;
      const vx = ex - px, vy = ey - py, vz = ez - pz, vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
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
      this.front.fill(0);
      this.emitEdges(this.creaseList, 1, eye);
    }

    // Borders: where an open sheet ends (a hem, a cuff, a lapel's edge),
    // its silhouette from either side however it faces; drawn where more
    // of the figure is behind it beside it, as a contour is (see the
    // vertex shader).
    this.emitEdges(this.borderList, 2, eye);
  }

  /** Only faces touching a crease need a facing test. Cache the sign
   * for adjacent edges, without computing a unit normal for every face. */
  private facesEye(t: number, eye: ArrayLike<number>) {
    if (this.front[t]) return this.front[t] === 1;
    const { tris, P } = this;
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const d = (uy * vz - uz * vy) * (eye[0] - P[a]) + (uz * vx - ux * vz) * (eye[1] - P[a + 1])
            + (ux * vy - uy * vx) * (eye[2] - P[a + 2]);
    this.front[t] = d > 0 ? 1 : 2;
    return d > 0;
  }

  private emitEdges(edges: ArrayLike<number>, kind: 1 | 2, eye: ArrayLike<number>) {
    const start = this.ptCount, { atVertex, used, edgeV, edgeT } = this;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i] * 2;
      if (kind === 1 && !this.facesEye(edgeT[e], eye) && !this.facesEye(edgeT[e + 1], eye)) continue;
      const a = edgeV[e], b = edgeV[e + 1];
      if (atVertex[a] < 0) { atVertex[a] = this.vertexPoint(a); used.push(a); }
      if (atVertex[b] < 0) { atVertex[b] = this.vertexPoint(b); used.push(b); }
      this.link(atVertex[a], atVertex[b]);
    }
    for (const v of used) atVertex[v] = -1;
    used.length = 0;
    this.emitChains(start, kind);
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
    p[o + 15] = this.part[oa];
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
    p[o + 15] = this.part[r];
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
    if (from === to) return;
    if (this.seen.length < to - from) this.seen = new Uint8Array(2 * (to - from));
    const seen = this.seen.fill(0, 0, to - from), chain = this.chain;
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
    if (this.lengths.length <= count) this.lengths = new Float32Array(count * 2);
    const s = this.lengths;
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
        v[o + 23] = closed ? -length : length;
        v[o + 24] = kind;
        v[o + 25] = p[at + 15];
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
layout(location = 8) in vec4 aMisc;  // side (-1, 1), along it (model units), its length (-1: a loop), kind (0 contour, 1 crease, 2 border)
layout(location = 9) in float aPart; // which part of the mesh it's on (see partsOf)
// (its length: negative for a loop)
uniform mat4 uModel, uView, uProj;
uniform vec4 uViewport;              // the target's pixels: x y w h
uniform highp sampler2D uEdges;      // the figure's view depth (0: not it) and normal
uniform float uSoft[${MAX_TEXTURES}];
uniform vec4 uA;  // width px, gap (view units), wobble px, waves a model unit
uniform vec4 uB;  // px a model unit, taper px, boil seed, pressure
uniform float uTol;  // how far behind what's drawn there a point may be and still show (view units)
uniform float uOuter;  // how strong the outer edge's line is, against the scene (0: none)
uniform float uInner;  // and the lines inside her (an arm over the coat, a crease): lighter far off
uniform float uReach;  // how far out from a contour to look for more of the figure behind it, px
out vec2 vUV;
flat out float vTex;
out vec3 vColor;
out float vAcross;
out vec3 vBody;  // where on her body, at the picture's scale (px): the noise along a line, fixed to her
out float vAlpha;
out float vHalf;
out float vPress;
out float vOutward;  // px out from the line's middle, toward the scene beside it (where there is)
out float vScene;    // how much of the line is the outer edge's, against the scene (0-1)
flat out float vSoft;
${NOISE}
${EDGE_GLSL}
vec2 toPx(vec4 c) { return (c.xy / c.w * 0.5 + 0.5) * uViewport.zw + uViewport.xy; }
void main() {
  mat4 mv = uView * uModel;
  vec4 v = mv * vec4(aPos, 1.0);
  vec4 c = uProj * v;
  vUV = aUV; vTex = aTex; vColor = aColor;
  vAlpha = 0.0; vAcross = 0.0; vBody = vec3(0.0); vHalf = 0.0; vPress = 1.0; vOutward = 0.0; vScene = 0.0; vSoft = 0.0;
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
  // (Faded in over a tolerance, not cut, and judged on the nearest
  // pixels around it, so a point on the silhouette doesn't blink as it
  // slides from one pixel to the next. The tolerance is the surface's
  // own change in depth over a couple of pixels there, by its slope, and a
  // little: loose where it turns edge-on, near the contours, and tight
  // where it faces the camera, so a collar's rim tucked a millimetre under
  // the chin stays hidden. That's for its own part's surface; another
  // part, the coat in front of the top a few millimetres under it, hides
  // it if it's in front at all, a tenth of that, so the top's lines don't
  // show through the coat's edge as she breathes.)
  // (Every test on the depth image here is made at the four pixels
  // round the point and weighed by how near it is to each, as a shadow
  // map's are filtered: a point sliding across the picture as she breathes
  // passes smoothly from one pixel's answer to the next's, not jumping
  // between them.)
  float pix = 2.0 / (uProj[1][1] * uViewport.w);  // a pixel's size at a depth of 1
  float vis = 0.0;
  vec2 f0 = s - 0.5;
  ivec2 i0 = ivec2(floor(f0));
  f0 -= floor(f0);
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    float wt = (o.x == 1 ? f0.x : 1.0 - f0.x) * (o.y == 1 ? f0.y : 1.0 - f0.y);
    vec4 here = texelFetch(uEdges, clamp(i0 + o, ivec2(0), last), 0);
    float tol = uTol + 2.5 * pix * here.r * length(here.yz) / max(edgeNz(here), 0.08);
    if (abs(edgePart(here) - aPart) > 0.5) tol *= 0.1;
    vis += wt * (here.r <= 0.0 ? 1.0 : 1.0 - smoothstep(0.5 * tol, tol, depth - here.r));
  }
  vis = smoothstep(0.2, 0.8, vis);
  // A contour, only where the figure is beside it, outward, well behind
  // it (an arm over the coat); not where the scene is. A border (a sheet's
  // edge), the same, on whichever side its sheet isn't.
  // (On soft materials, a face, only a well-marked overlap, the chin over
  // the neck, not the lips' or nostrils' little folds.)
  float soft0 = aTex >= 0.0 ? uSoft[int(aTex + 0.5)] : 0.0;
  float gap = uA.y * mix(1.0, 5.0, soft0);
  float line = uInner;
  float firm = 0.0;  // how clear an overlap it is: a soft material's line drawn full where it's well marked
  float scene = 0.0;  // how much of the line is the outer edge's, and toward which side
  vec2 outward = out2;
  if (aMisc.w < 0.5 || aMisc.w > 1.5) {
    line = 0.0;
    bool border = aMisc.w > 1.5;
    // (Out to a few pixels past the stroke's width: the contour, where the
    // smooth normals turn edge-on, can lie a few pixels inside the
    // triangles' own silhouette on a coarse mesh.)
    // Outward, the first thing past its own surface decides: more of the
    // figure well behind (a line), or the scene (its outer edge's line,
    // as strong as uOuter).
    // (Each sample decides as much as it's sure of, and what's left of the
    // decision passes on outward, so a line fades rather than snaps as
    // what's beside it shifts by a pixel.)
    for (int dirs = 0; dirs < 2; dirs++) {
      if (dirs == 1 && !border) break;
      vec2 dir = border ? (dirs == 0 ? side : -side) : out2;
      float left = 1.0, got = 0.0, sc = 0.0;
      for (int k = 0; k < 6; k++) {
        vec2 at = s + dir * (1.5 + uReach * float(k) / 5.0) - 0.5;
        ivec2 j0 = ivec2(floor(at));
        vec2 f = at - floor(at);
        // Of the four pixels round it, weighed: how much ends the search
        // with no line, how much decides, the line that gives, and how firm.
        float stop = 0.0, sure = 0.0, val = 0.0, fv = 0.0;
        for (int t = 0; t < 4; t++) {
          ivec2 o = ivec2(t & 1, t >> 1);
          float wt = (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y);
          vec4 nb = texelFetch(uEdges, clamp(j0 + o, ivec2(0), last), 0);
          // (A border with a surface just beside it at its own depth is a
          // seam, a sleeve's rim against the arm, the body's neck against the
          // head's: no line, on that side.)
          // (And one with more of the figure in front of it beside it is
          // tucked under that, the neck's rim inside the chin, a coat's edge
          // under an arm: the nearer part's own edge is the line there.)
          if ((border && nb.r > 0.0 && abs(nb.r - depth) < gap * 0.75) || (nb.r > 0.0 && nb.r < depth - gap)) { stop += wt; continue; }
          float su = nb.r <= 0.0 ? 1.0 : smoothstep(gap * 0.75, gap * 1.5 + 1e-4, nb.r - depth);
          // (A soft material's borders, the rim of a face's mouth slit or eye
          // holes, only against the scene: what shows through them is the
          // inside of the head, and the painted mouth is the mouth, not the
          // mesh's slit just above it.)
          float inner = border ? uInner * (1.0 - soft0) : uInner;
          if (nb.r <= 0.0) sc += left * wt * su;
          sure += wt * su;
          val += wt * su * (nb.r <= 0.0 ? uOuter : inner);
          fv += wt * su * (nb.r <= 0.0 ? 1.0 : (border ? 1.0 - soft0 : 1.0) * smoothstep(gap * 2.0, gap * 5.0, nb.r - depth));
        }
        got += left * val;
        firm = max(firm, left * fv);
        left *= max(1.0 - stop - sure, 0.0);
        if (left < 0.01) break;
      }
      line = max(line, got);
      if (sc > scene) { scene = sc; outward = dir; }
    }
  }
  // (A face's lines finer and lighter, its little folds; but where it
  // overlaps clearly, the jaw over the neck, its edge against the scene,
  // as full as any.)
  float soft = soft0 * (1.0 - firm);
  // Pressure and wobble: noise on the body (moving with it), reseeded at each step while the strokes are animated.
  vec3 q = aBind * uA.w + uB.z * vec3(3.7, 1.3, 2.9);
  float press = mix(1.0, 0.4 + 1.2 * fnoise(q * 0.7 + 31.0), uB.w);
  float sPx = aMisc.y * uB.x, lPx = aMisc.z * uB.x;
  // (Too small on the picture to read as a line, a button's rim or a
  // strand's tip far off, it fades out: a loop a few widths across, a
  // line a few widths long.)
  float small = smoothstep(6.0 * uA.x, 14.0 * uA.x, abs(lPx));
  float taper = aMisc.z > 0.0 ? smoothstep(0.0, 1.0, clamp(min(sPx, lPx - sPx) / max(uB.y, 1e-3), 0.0, 1.0)) : 1.0;
  float w = uA.x * press * mix(0.2, 1.0, taper) * mix(1.0, 0.5, soft);
  float wob = uA.z * (fnoise(q + 7.0) * 2.0 - 1.0);
  float halfw = 0.5 * w + 1.0;  // (a pixel more, for the edge's antialiasing)
  vec2 p = s + side * (wob + aMisc.x * halfw);
  vAcross = aMisc.x * halfw / max(0.5 * w, 1e-3);
  vOutward = aMisc.x * halfw * (dot(outward, side) < 0.0 ? -1.0 : 1.0);
  vScene = min(scene * uOuter / max(line, 1e-3), 1.0);  // (the share of its strength that's the outer edge's)
  vSoft = soft0;
  vHalf = 0.5 * w;
  vBody = aBind * uB.x;
  vPress = press;
  vAlpha = vis * line * small * mix(1.0, 0.55, soft);
  gl_Position = vec4(((p - uViewport.xy) / uViewport.zw * 2.0 - 1.0) * c.w, c.z, c.w);
}`;

const strokeFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2DArray;
in vec2 vUV;
flat in float vTex;
in vec3 vColor;
in float vAcross;
in vec3 vBody;
in float vAlpha;
in float vHalf;
in float vPress;
in float vOutward;
in float vScene;
flat in float vSoft;
uniform highp sampler2DArray uTextures;
uniform vec3 uBite;  // the silhouette's bites (see SkinnedLayer.ragged): how deep (px), how far into the lines (0-1), the paint's step
uniform bool uHasTex;
uniform bool uUseTex;
uniform float uCutoff[${MAX_TEXTURES}];
uniform int uBrush;
uniform float uDarken;
out vec4 o;
${NOISE}
${GRADE_GLSL}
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
    // (A line a pixel or so wide, far off, frays and greys less: the same
    // ragging would leave it a row of specks. It's lighter instead.)
    float thick = smoothstep(1.0, 3.0, 2.0 * vHalf);
    float frayed = inside - vHalf * 0.8 * fnoise(vBody * 0.3 + vec3(side * 5.0, 21.0, 0.0)) - 0.6 * thick * fnoise(vBody * 1.1 + vec3(side * 3.0, 17.0, 0.0));
    float body = clamp(frayed / max(vHalf * 0.5, 0.75), 0.0, 1.0);
    // (The grain greys it, a little where the lead's pressed, more where
    // it's light; the skips lighten it, never break it into specks.)
    float skip = smoothstep(0.2, 0.45, fnoise(vBody * 0.05 + vec3(1.0, 23.0, 0.0)));
    float grain = smoothstep(0.2, 0.8, tooth + 0.25 * (vPress - 1.0));
    cov = mix(0.75 * clamp(inside + 0.5, 0.0, 1.0), smoothstep(0.0, 0.4, body), thick) * mix(mix(0.7, 0.45, thick), 1.0, grain) * mix(mix(0.85, 0.6, thick), 1.0, skip);
  } else if (uBrush == 1) {
    // Ink: solid, crisp.
    cov = clamp(inside + 0.5, 0.0, 1.0);
  } else if (uBrush == 2) {
    // A dry brush: ragged edges, bristles dragging gaps along it, drier where it's light.
    float rag = inside - 1.2 * fnoise(vBody * 0.25 + vec3(vAcross * 2.0, 7.0, 0.0));
    float hair = fnoise(vBody * 0.012 + vec3(vAcross * max(vHalf, 1.0) * 0.7, 5.0, 0.0));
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
  // The outline's bites (the figure's own, the same noise on the body)
  // eating into its line against the scene, in from the line's outer side.
  if (uBite.x > 0.0 && uBite.y > 0.0 && vScene > 0.0) {
    vec3 rq = vBody / max(uBite.x, 0.5) + uBite.z * vec3(2.1, 0.7, 1.9);
    float bite = 0.55 * fnoise(rq * 0.35) + 0.3 * fnoise(rq * 1.1 + 3.0) + 0.15 * fnoise(rq * 3.2 + 8.0);
    float deep = uBite.x * smoothstep(0.3, 0.75, bite) * (1.0 - 0.9 * vSoft) * uBite.y;
    float fromOut = vHalf - vOutward;  // px in from the line's outer side
    cov *= 1.0 - min(vScene, 1.0) * smoothstep(fromOut - 0.5, fromOut + 0.5, deep);
  }
  float a = cov * vAlpha;
  o = vec4(grade(col * (1.0 - uDarken)) * a, a);
}`;

/** How the strokes look (see SkinnedLayer.outline). */
export interface StrokeStyle {
  width: number;
  darken: number;
  gap: number;
  outer: number;
  crease: number;
  /** Folds' lines, found on the picture (see foldFrag): 0 none; more, gentler folds too. */
  folds?: number;
  brush: Brush;
  wobble: number;
  wave: number;
}

// Laying the strokes' texture over the picture: one triangle over it all,
// at the near end of the depth range it's drawn in.
const overlayVert = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  gl_Position = vec4(p, -1.0, 1.0);
}`;
const overlayFrag = /* glsl */ `#version 300 es
precision highp float;
uniform highp sampler2D uLines;
out vec4 o;
void main() {
  o = texelFetch(uLines, ivec2(gl_FragCoord.xy), 0);
  if (o.a <= 0.002) discard;
}`;

// The folds' lines, found on the picture, not the mesh: where her surface
// folds sharply inward (an arm's sleeve sewn to the coat, a collar meeting
// the neck; where two of her parts run into each other), the kind of edge
// a contour, where the surface turns away, never is. Found from the depth
// alone, as its second difference: each pixel of her compares itself with
// the two pixels a line's width either side of it, across each of four
// directions. On a plane, or a gently curved surface, they're as far as it
// is, on average; across a fold that runs into the picture (a valley) they're
// nearer, by about the line's width times the change in the depth's slope,
// so that over the width, half the tangent of the fold's angle where it
// faces the camera, is the measure, and over a threshold (from the angle
// set) a line. Only the depth, which changes smoothly as she moves, so the
// line does too, pixel to pixel and frame to frame (a triangle's normal
// would jump from one to the next); and the measure falls off linearly to
// nothing a width from the fold, so the line has a soft edge. A ridge (a
// coarse mesh's rounded arm, all ridges between its faces) is the other
// sign and isn't drawn; where the depth jumps, one part in front of
// another, that's the strokes'; and soft materials, a face, keep their
// painted features. Black, as opaque as the lines are dark, so the picture
// under it is darkened as the strokes darken theirs, with the pencil's or
// charcoal's grain.
const foldFrag = /* glsl */ `#version 300 es
precision highp float;
uniform highp sampler2D uEdges;  // the figure's view depth (0: not it) and normal (z 4 more: soft)
uniform float uPix;      // a pixel's size at a view depth of 1
uniform float uK;        // how far either side it looks, px (the line's width)
uniform float uM;        // a fold whose measure is over this is a line
uniform float uStrength; // how dark (its alpha)
uniform int uBrush;
out vec4 o;
${NOISE}
${GRADE_GLSL}
${EDGE_GLSL}
vec4 at(ivec2 p) { return texelFetch(uEdges, clamp(p, ivec2(0), textureSize(uEdges, 0) - 1), 0); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 e = at(p);
  if (e.x <= 0.0 || edgeSoft(e)) discard;
  float best = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 dir = i == 0 ? vec2(1, 0) : i == 1 ? vec2(0, 1) : i == 2 ? vec2(0.7071, 0.7071) : vec2(0.7071, -0.7071);
    ivec2 off = ivec2(round(dir * uK));
    vec4 a = at(p + off), b = at(p - off);
    if (a.x <= 0.0 || b.x <= 0.0 || edgeSoft(a) || edgeSoft(b)) continue;
    float run = length(vec2(off)) * uPix * e.x;  // the offset's length on her, view units
    // Steeper than about 80° to 85° either side: the depth jumps there, an edge, not a fold.
    float jump = max(abs(a.x - e.x), abs(b.x - e.x)) / run;
    float fold = (e.x - 0.5 * (a.x + b.x)) / run;
    best = max(best, smoothstep(0.75 * uM, 1.25 * uM, fold) * (1.0 - smoothstep(6.0, 12.0, jump)));
  }
  if (best <= 0.01) discard;
  vec2 q = gl_FragCoord.xy;
  float cov = 1.0;
  if (uBrush == 0 || uBrush == 3) {
    vec2 slant = vec2(q.x * 0.94 + q.y * 0.34, q.y * 0.94 - q.x * 0.34);
    float tooth = 0.55 * fnoise(vec3(slant * vec2(0.7, 0.16), 3.0)) + 0.3 * fnoise(vec3(q * 0.45, 9.0)) + 0.15 * fnoise(vec3(q * 1.3, 4.0));
    cov = mix(0.45, 1.0, smoothstep(0.2, 0.8, tooth));
  } else if (uBrush == 4) cov = 0.7;
  // (Black, through her effects: what her lines' darkest is.)
  float a = best * cov * uStrength;
  o = vec4(grade(vec3(0.0)) * a, a);
}`;

/** Draws a Contours' strokes into a texture the size of the target (premultiplied colour), for the figure to lay over itself. */
export class StrokeRenderer {
  private prog: WebGLProgram;
  private overlayProg: WebGLProgram;
  private lines: WebGLUniformLocation | null;
  private foldProg: WebGLProgram;
  private emptyVao: WebGLVertexArrayObject;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private fu: Record<string, WebGLUniformLocation | null> = {};
  private vao: WebGLVertexArrayObject;
  private vb: WebGLBuffer;
  private ib: WebGLBuffer;
  private uploaded?: Contours;
  private version = -1;
  tex: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private w = 0;
  private h = 0;

  constructor(private gl: WebGL2RenderingContext) {
    this.prog = linkProgram(gl, strokeVert, strokeFrag, 'stroke');
    this.overlayProg = linkProgram(gl, overlayVert, overlayFrag, 'stroke overlay');
    this.lines = gl.getUniformLocation(this.overlayProg, 'uLines');
    this.foldProg = linkProgram(gl, overlayVert, foldFrag, 'folds');
    CharacterEffects.link(gl, this.prog);
    CharacterEffects.link(gl, this.foldProg);
    for (const name of ['uEdges', 'uPix', 'uK', 'uM', 'uStrength', 'uBrush', 'uGradeSize']) this.fu[name] = gl.getUniformLocation(this.foldProg, name);
    this.emptyVao = gl.createVertexArray()!;
    for (const name of ['uModel', 'uView', 'uProj', 'uViewport', 'uEdges', 'uSoft', 'uA', 'uB', 'uTol', 'uReach', 'uOuter', 'uInner', 'uTextures', 'uHasTex', 'uUseTex', 'uCutoff', 'uBrush', 'uDarken', 'uGradeSize', 'uBite'])
      this.u[name] = gl.getUniformLocation(this.prog, name);
    this.vao = gl.createVertexArray()!;
    this.vb = gl.createBuffer()!;
    this.ib = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vb);
    const at = [[0, 3, 0], [1, 3, 3], [2, 3, 6], [3, 3, 9], [4, 3, 12], [5, 2, 15], [6, 1, 17], [7, 3, 18], [8, 4, 21], [9, 1, 25]];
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
    style: StrokeStyle; width: number; reach: number; gap: number; tol: number; wobble: number; waves: number; pxPerUnit: number; seed: number;
    /** How strong the lines inside the figure are, 0-1 (default 1); its outer edge's are style.outer. */
    inner?: number;
    /** Her effects' table's size, on its unit (see CharacterEffects.bind; 0 or unset: none). */
    grade?: number;
    /** The silhouette's bites (see SkinnedLayer.ragged): how deep, px; how far into the outer lines, 0-1; the paint's step (0-250). Unset: none. */
    bite?: { depth: number; eat: number; step: number };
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
    const folds = Math.min(Math.max(o.style.folds ?? 0, 0), 1);
    if (folds > 0) {
      // The folds first, under the strokes. (A fold sharper than 75°, for
      // a little; than 30°, for all: half its angle's tangent.)
      const fu = this.fu;
      gl.useProgram(this.foldProg);
      gl.bindVertexArray(this.emptyVao);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, o.edges);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(fu.uEdges, 2);
      gl.uniform1f(fu.uPix, 2 / (o.proj[5] * vp[3]));
      gl.uniform1f(fu.uK, Math.max(o.width, 1.5));
      gl.uniform1f(fu.uM, Math.tan(((75 - 45 * folds) * Math.PI) / 360));
      gl.uniform1f(fu.uStrength, Math.min(Math.max(o.style.darken, 0), 1) * Math.min(Math.max(o.inner ?? 1, 0), 1));
      gl.uniform1f(fu.uGradeSize, o.grade ?? 0);
      gl.uniform1i(fu.uBrush, Math.max(0, BRUSHES.indexOf(o.style.brush)));
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    }
    if (c.indexCount) {
      gl.useProgram(this.prog);
      gl.bindVertexArray(this.vao);
      if (this.uploaded !== c || this.version !== c.version) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.vb);
        gl.bufferData(gl.ARRAY_BUFFER, c.verts, gl.DYNAMIC_DRAW, 0, c.vertCount * STRIDE);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, c.index, gl.DYNAMIC_DRAW, 0, c.indexCount);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        this.uploaded = c;
        this.version = c.version;
      }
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
      gl.uniform1f(u.uReach, o.reach);
      gl.uniform1f(u.uOuter, Math.min(Math.max(s.outer ?? 0, 0), 1));
      gl.uniform1f(u.uInner, Math.min(Math.max(o.inner ?? 1, 0), 1));
      gl.uniform3f(u.uBite, o.bite?.depth ?? 0, o.bite?.eat ?? 0, o.bite?.step ?? 0);
      gl.uniform1f(u.uGradeSize, o.grade ?? 0);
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

  /**
   * Lay the strokes (as last drawn) over the bound target, as they are:
   * premultiplied, with the blending and depth test as set. They reach
   * past the figure's silhouette (its outer edge's line, half outside it).
   * Leaves the program and vertex array unbound, texture unit 3 holding them.
   */
  overlay() {
    const gl = this.gl;
    if (!this.tex) return;
    gl.useProgram(this.overlayProg);
    gl.bindVertexArray(this.emptyVao);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.lines, 3);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.prog);
    gl.deleteProgram(this.overlayProg);
    gl.deleteProgram(this.foldProg);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.emptyVao);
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
