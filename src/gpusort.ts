/**
 * Back-to-front depth sort on the GPU, in WebGL2 fragment-shader passes (it
 * has no compute shaders): a bitonic sort of (splat index, depth key) pairs in
 * an RG32UI texture, 4096 per row, padded to a power of two.
 *
 * A bitonic sort over n items is log²(n)/2 compare-and-swap steps; one pass
 * per step would be 210 passes for a million splats, each with a fixed cost
 * (about 0.1 ms) on top of reading and writing every pair. So passes do
 * several steps at once, in registers:
 * - local: every step closer than BLOCK, for a whole aligned block of BLOCK
 *   pairs (the first pass sorts each block outright);
 * - far: up to FAR consecutive steps of BLOCK or more, for the 2^FAR pairs
 *   they mix.
 * Each fragment reads the pairs it needs, runs the network unrolled (constant
 * indices only: indexing an array by a variable puts it in slow memory) and
 * writes its own result. A million splats takes 75 passes, about 5 ms.
 *
 * The keys come from the packed splats on the GPU, so nothing is read back or
 * uploaded per sort. They match `DepthSorter`'s order: the back layer first,
 * then far to near, ties by index; splats the worker would leave out (back
 * layer, in front of the core) sort last with key 0xffffffff, and the stroke
 * shaders skip them.
 */

const BLOCK = 8;
const FAR = 3;
const WIDTH = 4096;
/**
 * The most splats (padded) 'auto' sorts on the GPU. The sort's time comes out
 * of the frame (on an M5 Pro: 512k 2.3 ms, 1M 4.9 ms, 2M 8 ms), while
 * the worker's is on another core; above this, turning the camera loses more
 * frames to it (about 10-15% at 1M) than an order that's always current is
 * worth.
 */
export const GPU_SORT_MAX = 1 << 19;

const vert = /* glsl */ `#version 300 es
in vec2 aCorner;
void main() { gl_Position = vec4(aCorner, 0.0, 1.0); }
`;

const head = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uSrc;
uniform int uK;
uniform int uJ;
out uvec2 o;
// Pairs are (splat index, key); order by key, then index.
bool lt(uvec2 a, uvec2 b) { return a.y < b.y || (a.y == b.y && a.x < b.x); }
uvec2 at(int i) { return texelFetch(uSrc, ivec2(i & ${WIDTH - 1}, i >> 12), 0).xy; }
#define CS(a, b, up) { uvec2 x_ = a, y_ = b; bool s_ = lt(y_, x_) == (up); a = s_ ? y_ : x_; b = s_ ? x_ : y_; }
`;

/** v[sel] for sel of `bits` bits, with constant indices. */
function select(bits: number, sel: string) {
  const pick = (lo: number, n: number): string => n === 1 ? `v${lo}`
    : `((${sel} & ${n >> 1}) != 0 ? ${pick(lo + (n >> 1), n >> 1)} : ${pick(lo, n >> 1)})`;
  return pick(0, 1 << bits);
}

/** `steps` steps from distance uJ down (all at least BLOCK), in stage uK. */
function farFrag(steps: number) {
  const n = 1 << steps;
  let s = head + `void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int i = p.x + (p.y << 12);
  int lowJ = uJ >> ${steps - 1};
  int mask = (uJ << 1) - lowJ;  // the bits these steps flip
  int base = i & ~mask;
  bool up = (i & uK) == 0;      // the same for all of them (uK > uJ)
`;
  for (let l = 0; l < n; l++) s += `  uvec2 v${l} = at(base | ${l} * lowJ);\n`;
  for (let t = 0; t < steps; t++) {
    const d = 1 << (steps - 1 - t);
    for (let l = 0; l < n; l++) if (!(l & d)) s += `  CS(v${l}, v${l | d}, up)\n`;
  }
  const sel = Array.from({ length: steps }, (_, t) => `((i & (lowJ << ${t})) != 0 ? ${1 << t} : 0)`).join(' | ');
  return `${s}  int sel = ${sel};\n  o = ${select(steps, 'sel')};\n}\n`;
}

/** Steps closer than BLOCK within each block: of stage uK, or (first) all of stages 2..BLOCK. */
function localFrag(first: boolean) {
  let s = head + `void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int i = p.x + (p.y << 12);
  int base = i & ~${BLOCK - 1};
  bool upB = (base & ${first ? BLOCK : 'uK'}) == 0;
`;
  for (let l = 0; l < BLOCK; l++) s += `  uvec2 v${l} = at(base + ${l});\n`;
  const stages: (number | null)[] = [];
  if (first) for (let k = 2; k <= BLOCK; k <<= 1) stages.push(k);
  else stages.push(null);
  for (const k of stages) {
    for (let d = (k ?? BLOCK) >> 1; d > 0; d >>= 1) {
      for (let l = 0; l < BLOCK; l++) {
        if (l & d) continue;
        const up = k === null || k === BLOCK ? 'upB' : (l & k) === 0 ? 'true' : 'false';
        s += `  CS(v${l}, v${l | d}, ${up})\n`;
      }
    }
  }
  return `${s}  o = ${select(Math.log2(BLOCK), '(i - base)')};\n}\n`;
}

/** Each splat's pair: its index and its key (from the packed splats; see pack.ts). */
const keyFrag = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D uSplats;
uniform int uCount;
uniform vec4 uAxis;      // view-space -z: depth = dot(uAxis.xyz, p) + uAxis.w
uniform bool uLayered;   // a back layer: it sorts first
uniform float uCoreNear; // back-layer splats nearer than this are left out
out uvec2 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int i = p.x + (p.y << 12);
  if (i >= uCount) { o = uvec2(0xffffffffu); return; }
  ivec2 tc = ivec2((i & 1023) << 1, i >> 10);
  uvec4 t0 = texelFetch(uSplats, tc, 0);
  bool back = (texelFetch(uSplats, tc + ivec2(1, 0), 0).w & 0x8000u) != 0u;
  float d = dot(uAxis.xyz, uintBitsToFloat(t0.xyz)) + uAxis.w;
  if (uLayered && back && d < uCoreNear) { o = uvec2(uint(i), 0xffffffffu); return; }
  // Float bits made to sort as the numbers do, then flipped: far first.
  uint b = floatBitsToUint(d);
  uint m = (b & 0x80000000u) != 0u ? ~b : (b | 0x80000000u);
  uint key = (uLayered && !back ? 0x80000000u : 0u) | (~m >> 1);
  o = uvec2(uint(i), min(key, 0xfffffffeu));
}
`;

interface Prog { program: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }
interface Buf { tex: WebGLTexture; fbo: WebGLFramebuffer }

export class GpuSorter {
  private gl: WebGL2RenderingContext;
  private key: Prog;
  private first: Prog;
  private local: Prog;
  private far: Prog[];
  private bufs: Buf[] = [];
  private size = 0;

  constructor(gl: WebGL2RenderingContext, link: (vs: string, fs: string) => Prog) {
    this.gl = gl;
    this.key = link(vert, keyFrag);
    this.first = link(vert, localFrag(true));
    this.local = link(vert, localFrag(false));
    this.far = [1, 2, 3].map((n) => link(vert, farFrag(n)));
  }

  /** The padded size a sort of `count` splats takes. */
  static padded(count: number) {
    let n = BLOCK;
    while (n < count) n *= 2;
    return n;
  }

  private ensure(n: number) {
    if (n === this.size) return;
    const gl = this.gl;
    this.free();
    this.size = n;
    for (let b = 0; b < 2; b++) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32UI, WIDTH, n / WIDTH, 0, gl.RG_INTEGER, gl.UNSIGNED_INT, null);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.bufs.push({ tex, fbo });
    }
  }

  /**
   * Sort `count` splats of the packed texture `splats` for the view matrix
   * `view`; returns the texture holding the order (index in .r, 4096 per
   * row). Leaves the full-screen quad's VAO (`quad`) bound; the caller sets
   * up its own state after.
   */
  sort(splats: WebGLTexture, count: number, view: Float32Array, quad: WebGLVertexArrayObject,
    layers: { center: [number, number, number]; coreRadius: number } | null): WebGLTexture {
    const gl = this.gl;
    const n = GpuSorter.padded(count);
    // Keep a full row allocated for the shared order texture layout, but
    // a small layer only needs a power-of-two prefix of its first row.
    this.ensure(Math.max(n, WIDTH));
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, Math.min(n, WIDTH), Math.max(1, n / WIDTH));
    gl.bindVertexArray(quad);
    gl.activeTexture(gl.TEXTURE0);

    const ax = -view[2], ay = -view[6], az = -view[10], aw = -view[14];
    let src = 1, dst = 0;
    let active: Prog | undefined;
    const pass = (p: Prog, k: number, j: number) => {
      // Each program has a single sampler, left on its default unit 0.
      // Consecutive far passes in the same stage only change the stride.
      if (active !== p) {
        active = p;
        gl.useProgram(p.program);
        if (k) gl.uniform1i(p.u.uK, k);
      }
      if (j) gl.uniform1i(p.u.uJ, j);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bufs[dst].fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.bufs[src].tex);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      [src, dst] = [dst, src];
    };

    // Keys.
    const k = this.key;
    gl.useProgram(k.program);
    gl.bindTexture(gl.TEXTURE_2D, splats);
    gl.uniform1i(k.u.uCount, count);
    gl.uniform4f(k.u.uAxis, ax, ay, az, aw);
    gl.uniform1i(k.u.uLayered, layers ? 1 : 0);
    const c = layers?.center ?? [0, 0, 0];
    gl.uniform1f(k.u.uCoreNear, layers ? ax * c[0] + ay * c[1] + az * c[2] + aw - layers.coreRadius : -1e30);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bufs[dst].fbo);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    [src, dst] = [dst, src];

    // Bitonic sort.
    const lb = Math.log2(BLOCK);
    pass(this.first, 0, 0);
    for (let stage = BLOCK * 2; stage <= n; stage <<= 1) {
      let j = stage >> 1;
      while (j >= BLOCK) {
        const steps = Math.min(FAR, Math.log2(j) - lb + 1);
        pass(this.far[steps - 1], stage, j);
        j >>= steps;
      }
      pass(this.local, stage, 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return this.bufs[src].tex;
  }

  private free() {
    const gl = this.gl;
    for (const b of this.bufs) {
      gl.deleteTexture(b.tex);
      gl.deleteFramebuffer(b.fbo);
    }
    this.bufs = [];
    this.size = 0;
  }

  dispose() {
    this.free();
    const gl = this.gl;
    for (const p of [this.key, this.first, this.local, ...this.far]) gl.deleteProgram(p.program);
  }
}
