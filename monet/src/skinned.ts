/**
 * A skinned mesh as a sploot layer: skinned on the GPU (each vertex by up to
 * four bones, their matrices in a float texture), toon shaded in soft bands,
 * outlined in ink (see `outline`) and painted in dabs to sit among the
 * strokes (see `paint`); faceted for a low-poly model.
 *
 * Sploot sorts a layer's parts among the splats each by its centre, a part
 * all in front of or all behind each splat. So the mesh is split by bone:
 * each triangle goes with the bone that moves it most, and bones with only
 * a few triangles (fingers, toes, a neck) join their parent's. Each part's
 * centre follows its bone, so a leg can pass behind a trunk while the arm
 * on the near side stays in front of it.
 */
import type { Layer, LayerDrawContext, Vec3 } from 'sploot';
import type { SkinnedModel } from './rig';

const vert = /* glsl */ `#version 300 es
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in uvec4 aBones;
layout(location = 4) in vec4 aWeights;
uniform mat4 uModel, uView, uProj;
uniform highp sampler2D uJoints;
uniform float uOutline;  // > 0: the outline's hull, this many target pixels wide
uniform float uPxScale;  // a target pixel at view distance 1, view units
out vec3 vPos;
out vec3 vNormal;
out vec3 vColor;
out vec3 vBind;   // where it is on the body (bind space): the paint stays put as it moves
out vec3 vBindN;
flat out vec3 vFlatColor;  // (one colour a triangle, for low poly)
mat4 joint(uint i) {
  int x = int(i) * 4;
  return mat4(texelFetch(uJoints, ivec2(x, 0), 0), texelFetch(uJoints, ivec2(x + 1, 0), 0),
              texelFetch(uJoints, ivec2(x + 2, 0), 0), texelFetch(uJoints, ivec2(x + 3, 0), 0));
}
void main() {
  mat4 skin = joint(aBones.x) * aWeights.x + joint(aBones.y) * aWeights.y
            + joint(aBones.z) * aWeights.z + joint(aBones.w) * aWeights.w;
  mat4 mv = uView * uModel * skin;
  vec4 p = mv * vec4(aPos, 1.0);
  vNormal = mat3(mv) * aNormal;
  if (uOutline > 0.0) {
    // The outline: an inverted hull, the surface pushed out along its
    // normal (the same pixels wide near or far, and a little wider or
    // narrower along it, as an inked line is), then pushed back behind the
    // surface so only what sticks out past the silhouette shows.
    uint h = uint(int(floor(aPos.x * 61.0)) * 73856093 ^ int(floor(aPos.y * 61.0)) * 19349663 ^ int(floor(aPos.z * 61.0)) * 83492791);
    h ^= h >> 13; h *= 0x5bd1e995u; h ^= h >> 15;
    float w = uOutline * uPxScale * -p.z * (0.8 + 0.4 * float(h & 255u) / 255.0);
    p.xyz += normalize(vNormal) * w;
    p.xyz += normalize(p.xyz) * w * 4.0;
  }
  vPos = p.xyz;
  vColor = aColor;
  vFlatColor = aColor;
  vBind = aPos;
  vBindN = aNormal;
  gl_Position = uProj * p;
}`;

// Toon shaded, in soft-edged bands (shadow, half light, light, and a rim),
// and painted: the surface is covered in dabs (stretched cells of a
// Voronoi pattern on the body, each laid its own way), each a little
// lighter or darker, warmer or cooler, with bristle streaks along it; the
// light's bands break along them, as a painter's would.
const frag = /* glsl */ `#version 300 es
precision highp float;
in vec3 vPos;
in vec3 vNormal;
in vec3 vColor;
in vec3 vBind;
in vec3 vBindN;
flat in vec3 vFlatColor;
uniform vec3 uLight;   // toward the key light, view space
uniform vec3 uUp;      // the world's up, view space
uniform bool uFlat;
uniform vec2 uPaint;   // dabs per model unit, and how much paint (0: plain toon)
uniform vec4 uLine;    // the outline's colour; a = 1 while drawing it
out vec4 o;

uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x;
}
uint cellHash(ivec3 c) {
  return hash(uint(c.x) * 73856093u ^ uint(c.y) * 19349663u ^ uint(c.z) * 83492791u);
}
vec3 rand3(uint h) {
  return vec3(float(h & 1023u), float((h >> 10) & 1023u), float((h >> 20) & 1023u)) / 1023.0;
}
// Smooth 1D value noise (for the bristles).
float noise1(float x, float seed) {
  float i = floor(x), f = fract(x);
  float a = float(hash(uint(int(i) + 4096) ^ uint(seed * 65535.0)) & 1023u) / 1023.0;
  float b = float(hash(uint(int(i) + 4097) ^ uint(seed * 65535.0)) & 1023u) / 1023.0;
  return mix(a, b, f * f * (3.0 - 2.0 * f));
}
// A step at t, softened over w either side: a band's edge, rounded.
float band(float x, float t, float w) { return smoothstep(t - w, t + w, x); }

void main() {
  if (uLine.a > 0.0) { o = vec4(uLine.rgb, 1.0); return; }
  vec3 v = normalize(-vPos);
  // Faceted (low-poly models): the triangle's own normal; else the smooth one.
  vec3 n = uFlat ? normalize(cross(dFdx(vPos), dFdy(vPos))) : normalize(vNormal);
  n = faceforward(n, -v, n);
  vec3 col = uFlat ? vFlatColor : vColor;

  // The dab this pixel is in: the nearest of a jittered point a cell, each
  // dab stretched along its own direction on the surface (so they're
  // strokes, overlapping one way and another, not round cells).
  float paint = uPaint.y;
  vec3 dab = vec3(0.5), q = vBind * uPaint.x;
  float bristle = 0.5;
  if (paint > 0.0) {
    vec3 bn = normalize(vBindN);
    ivec3 c0 = ivec3(floor(q));
    float f1 = 1e9;
    uint best = 0u;
    vec3 at = vec3(0.0), dir = vec3(1.0, 0.0, 0.0);
    for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      ivec3 c = c0 + ivec3(x, y, z);
      uint h = cellHash(c);
      vec3 pt = vec3(c) + 0.15 + 0.7 * rand3(h);
      vec3 r = rand3(hash(h ^ 0x5bd1e995u)) - 0.5;
      vec3 d = normalize(r - dot(r, bn) * bn + 1e-4);
      vec3 e = q - pt;
      float along = dot(e, d);
      float dist = length(vec2(along / 2.6, length(e - along * d)));
      if (dist < f1) { f1 = dist; best = h; at = pt; dir = d; }
    }
    dab = rand3(hash(best));
    // Bristle streaks along the dab, varying across it.
    float across = dot(q - at, cross(bn, dir));
    bristle = 0.6 * noise1(across * 16.0, dab.z) + 0.4 * noise1(across * 37.0, dab.x);
  }

  // The light, in bands whose edges the dabs and bristles push about.
  float key = dot(n, uLight) + paint * (0.28 * (dab.x - 0.5) + 0.14 * (bristle - 0.5));
  float lit = 0.5 * band(key, -0.05, 0.06) + 0.5 * band(key, 0.45, 0.06);
  // Cool shadows, warm light; the sky's blue on what faces up.
  vec3 shade = mix(vec3(0.6, 0.6, 0.74), vec3(1.08, 1.02, 0.92), lit);
  shade *= mix(1.0, 1.06, band(dot(n, uUp), 0.4, 0.15));
  float rim = band(1.0 - max(dot(n, v), 0.0) + 0.1 * paint * (bristle - 0.5), 0.72, 0.05);
  // Each dab's paint a little different: lighter or darker, warmer or cooler.
  vec3 pc = col * (1.0 + paint * (0.14 * (dab.y - 0.5) + 0.08 * (bristle - 0.5)));
  pc += paint * 0.035 * (dab.z - 0.5) * vec3(1.0, 0.2, -0.8);
  vec3 c = pc * shade + rim * 0.22 * mix(pc, vec3(1.0, 0.97, 0.9), 0.6);
  o = vec4(max(c, 0.0), 1.0);
}`;

interface Part {
  /** First index and index count. */
  start: number;
  count: number;
  /** The slot it follows, and its centre in bind space. */
  slot: number;
  local: Vec3;
}

export class SkinnedLayer implements Layer {
  visible = true;
  /** Toward the key light, view space (normalised when drawn): from the upper left, in front. */
  light: Vec3 = [-0.45, 0.7, 0.55];
  /** The world's up, for the sky light (set each frame). */
  up: Vec3 = [0, 1, 0];
  /**
   * The paint over the toon shading: how many dabs span the figure's
   * height, and how much they vary it (0: plain toon; 1: the default).
   */
  paint = { dabs: 48, amount: 1 };
  /**
   * The ink line round the figure and where its parts overlap: its width,
   * pixels for a 1000-pixel-high picture (scaled with the picture; 0 for
   * none), and its colour.
   */
  outline = { width: 2.4, color: [0.05, 0.04, 0.04] as Vec3 };
  /** The model's height, model units (for the dabs' size). */
  private height = 1;
  /** Column-major: the model's space to the world's. */
  readonly matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  private model: SkinnedModel | null = null;
  private parts: Part[] = [];
  private joints = new Float32Array(16);
  private version = 0;
  private centerBuf = new Float32Array(0);
  /** How much nearer than its centre each part is sorted, world units (see Layer.nearer). */
  readonly near: Float32Array = new Float32Array(0);
  private gl: WebGL2RenderingContext | null = null;
  private gpu: {
    prog: WebGLProgram; u: Record<string, WebGLUniformLocation | null>;
    vao: WebGLVertexArrayObject; bufs: WebGLBuffer[]; tex: WebGLTexture; uploaded: number; slots: number;
  } | null = null;

  /** Draw this model (its parts are worked out here). */
  setModel(model: SkinnedModel) {
    this.disposeGpu();
    this.model = model;
    let lo = Infinity, hi = -Infinity;
    for (let i = 1; i < model.positions.length; i += 3) { lo = Math.min(lo, model.positions[i]); hi = Math.max(hi, model.positions[i]); }
    this.height = hi > lo ? hi - lo : 1;
    this.parts = splitParts(model);
    (this as { near: Float32Array }).near = new Float32Array(this.parts.length);
    this.joints = new Float32Array(model.slots.length * 16);
    for (let i = 0; i < model.slots.length; i++) this.joints.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], i * 16);
    this.version++;
  }

  get partCount() {
    return this.parts.length;
  }

  /** Each part's bone slot and centre (bind space). */
  partBones(): { slot: number; local: Vec3 }[] {
    return this.parts.map((p) => ({ slot: p.slot, local: p.local }));
  }

  nearer(): ArrayLike<number> {
    return this.near;
  }

  /** This frame's skinning matrices (16 per slot, model space) and model matrix (copied). */
  setPose(slotMatrices: Float32Array, matrix: ArrayLike<number>) {
    this.joints.set(slotMatrices.subarray(0, this.joints.length));
    this.matrix.set(matrix);
    this.version++;
  }

  centers(): ArrayLike<number> {
    const n = this.parts.length;
    if (this.centerBuf.length !== n * 3) this.centerBuf = new Float32Array(n * 3);
    const c = this.centerBuf, j = this.joints, m = this.matrix;
    this.parts.forEach((p, i) => {
      const o = p.slot * 16, [x, y, z] = p.local;
      // Skinned (the part's bone), then into the world.
      const sx = j[o] * x + j[o + 4] * y + j[o + 8] * z + j[o + 12];
      const sy = j[o + 1] * x + j[o + 5] * y + j[o + 9] * z + j[o + 13];
      const sz = j[o + 2] * x + j[o + 6] * y + j[o + 10] * z + j[o + 14];
      c[i * 3] = m[0] * sx + m[4] * sy + m[8] * sz + m[12];
      c[i * 3 + 1] = m[1] * sx + m[5] * sy + m[9] * sz + m[13];
      c[i * 3 + 2] = m[2] * sx + m[6] * sy + m[10] * sz + m[14];
    });
    return c;
  }

  draw(part: number, ctx: LayerDrawContext) {
    const p = this.parts[part], model = this.model;
    if (!p || !model) return;
    const gl = ctx.gl;
    if (this.gl !== gl) {
      this.disposeGpu();
      this.gl = gl;
    }
    const g = (this.gpu ??= this.upload(gl, model));
    gl.useProgram(g.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g.tex);
    if (g.uploaded !== this.version) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, g.slots * 4, 1, gl.RGBA, gl.FLOAT, this.joints);
      g.uploaded = this.version;
    }
    gl.uniform1i(g.u.uJoints, 0);
    gl.uniformMatrix4fv(g.u.uModel, false, this.matrix);
    gl.uniformMatrix4fv(g.u.uView, false, ctx.view);
    gl.uniformMatrix4fv(g.u.uProj, false, ctx.proj);
    const [lx, ly, lz] = this.light, l = Math.hypot(lx, ly, lz) || 1;
    gl.uniform3f(g.u.uLight, lx / l, ly / l, lz / l);
    // The world's up in view space.
    const v = ctx.view, [ux, uy, uz] = this.up;
    const vx = v[0] * ux + v[4] * uy + v[8] * uz, vy = v[1] * ux + v[5] * uy + v[9] * uz, vz = v[2] * ux + v[6] * uy + v[10] * uz;
    const vl = Math.hypot(vx, vy, vz) || 1;
    gl.uniform3f(g.u.uUp, vx / vl, vy / vl, vz / vl);
    gl.uniform1i(g.u.uFlat, model.flat ? 1 : 0);
    gl.uniform2f(g.u.uPaint, this.paint.dabs / this.height, Math.max(this.paint.amount, 0));
    gl.bindVertexArray(g.vao);
    // The outline first, in the colour pass only (it's behind the surface,
    // so it never hides it, and the depth pre-pass doesn't need it).
    const line = ctx.pass === 'color' ? this.outline.width * ctx.height / 1000 : 0;
    if (line > 0) {
      // (A pixel at view distance 1: the projection's vertical scale over half the height.)
      gl.uniform1f(g.u.uPxScale, 2 / (ctx.proj[5] * ctx.height));
      gl.uniform1f(g.u.uOutline, line);
      const [r, gg, b] = this.outline.color;
      gl.uniform4f(g.u.uLine, r, gg, b, 1);
      gl.drawElements(gl.TRIANGLES, p.count, gl.UNSIGNED_INT, p.start * 4);
    }
    gl.uniform1f(g.u.uOutline, 0);
    gl.uniform4f(g.u.uLine, 0, 0, 0, 0);
    gl.drawElements(gl.TRIANGLES, p.count, gl.UNSIGNED_INT, p.start * 4);
    gl.bindVertexArray(null);
  }

  private upload(gl: WebGL2RenderingContext, m: SkinnedModel) {
    const prog = link(gl);
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const bufs: WebGLBuffer[] = [];
    const attr = (loc: number, data: ArrayBufferView, size: number, int = false) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      if (int) gl.vertexAttribIPointer(loc, size, gl.UNSIGNED_SHORT, 0, 0);
      else gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      bufs.push(b);
    };
    attr(0, m.positions, 3);
    attr(1, m.normals, 3);
    attr(2, m.colors, 3);
    attr(3, m.bones, 4, true);
    attr(4, m.weights, 4);
    // The indices, reordered part by part.
    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, partIndices.get(m)!, gl.STATIC_DRAW);
    bufs.push(ib);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    const slots = m.slots.length;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, slots * 4, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return { ...prog, vao, bufs, tex, uploaded: -1, slots };
  }

  private disposeGpu() {
    const gl = this.gl, g = this.gpu;
    if (gl && g) {
      gl.deleteProgram(g.prog);
      gl.deleteVertexArray(g.vao);
      for (const b of g.bufs) gl.deleteBuffer(b);
      gl.deleteTexture(g.tex);
    }
    this.gpu = null;
  }

  dispose() {
    this.disposeGpu();
    this.gl = null;
  }
}

/** Each model's indices in part order (worked out with the parts). */
const partIndices = new WeakMap<SkinnedModel, Uint32Array>();

/**
 * The mesh split by bone: each triangle with the slot that weighs most on
 * its corners; a slot with few triangles joins its nearest ancestor's part
 * (at most `max` parts, the smallest joining first).
 */
function splitParts(m: SkinnedModel, max = 24): Part[] {
  const tris = m.indices.length / 3, ns = m.slots.length;
  const owner = new Int32Array(tris);
  const w = new Float32Array(ns);
  for (let t = 0; t < tris; t++) {
    w.fill(0);
    for (let c = 0; c < 3; c++) {
      const v = m.indices[t * 3 + c];
      for (let k = 0; k < 4; k++) w[m.bones[v * 4 + k]] += m.weights[v * 4 + k];
    }
    let best = 0;
    for (let s = 1; s < ns; s++) if (w[s] > w[best]) best = s;
    owner[t] = best;
  }
  // Slots by joint, and each slot's parent slot (the nearest ancestor joint with a slot).
  const slotOf = new Map<number, number>();
  m.slots.forEach((s, i) => { if (!slotOf.has(s.joint)) slotOf.set(s.joint, i); });
  const parentSlot = m.slots.map((s) => {
    for (let j = m.joints[s.joint].parent; j >= 0; j = m.joints[j].parent) if (slotOf.has(j)) return slotOf.get(j)!;
    return -1;
  });
  const into = Array.from({ length: ns }, (_, i) => i);
  const find = (s: number): number => (into[s] === s ? s : (into[s] = find(into[s])));
  const count = new Float64Array(ns);
  for (let t = 0; t < tris; t++) count[owner[t]]++;
  const minTris = Math.max(8, tris * 0.015);
  const merge = (s: number) => {
    let p = parentSlot[s];
    while (p >= 0 && count[find(p)] === 0 && parentSlot[p] >= 0) p = parentSlot[p];
    const to = p >= 0 ? find(p) : [...count.keys()].filter((k) => k !== s && find(k) === k && count[k] > 0).sort((a, b) => count[b] - count[a])[0];
    if (to === undefined || to === s) return false;
    count[to] += count[s];
    count[s] = 0;
    into[s] = to;
    return true;
  };
  // Small ones first (deepest first, so a chain folds up into its root).
  const depth = (s: number) => { let d = 0; for (let p = parentSlot[s]; p >= 0; p = parentSlot[p]) d++; return d; };
  for (const s of [...Array(ns).keys()].sort((a, b) => depth(b) - depth(a))) if (count[s] > 0 && count[s] < minTris) merge(s);
  for (;;) {
    const live = [...Array(ns).keys()].filter((s) => find(s) === s && count[s] > 0);
    if (live.length <= max) break;
    live.sort((a, b) => count[a] - count[b]);
    if (!merge(live[0])) break;
  }
  // The parts, their triangles together.
  const groups = new Map<number, number[]>();
  for (let t = 0; t < tris; t++) {
    const g = find(owner[t]);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(t);
  }
  const indices = new Uint32Array(m.indices.length);
  const parts: Part[] = [];
  let at = 0;
  for (const [slot, list] of groups) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const start = at;
    for (const t of list) {
      for (let c = 0; c < 3; c++) {
        const v = m.indices[t * 3 + c];
        indices[at++] = v;
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], m.positions[v * 3 + k]);
          hi[k] = Math.max(hi[k], m.positions[v * 3 + k]);
        }
      }
    }
    parts.push({ start, count: at - start, slot, local: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] });
  }
  partIndices.set(m, indices);
  return parts;
}

function link(gl: WebGL2RenderingContext) {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`monet: skinned shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
    gl.deleteShader(s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`monet: skinned program: ${gl.getProgramInfoLog(p)}`);
  const u: Record<string, WebGLUniformLocation | null> = {};
  for (const name of ['uModel', 'uView', 'uProj', 'uJoints', 'uLight', 'uUp', 'uFlat', 'uPaint', 'uOutline', 'uPxScale', 'uLine']) u[name] = gl.getUniformLocation(p, name);
  return { prog: p, u };
}
