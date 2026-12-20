import type { WebGPUPipeline, WebGPUTarget } from 'sploot';
/**
 * Light from the character's sides, coloured by what's seen beside her, found
 * one of two ways (`sideLight.source`).
 *
 * `'picture'` (PictureSides): the picture itself, to her left and to her
 * right, as it's shown. After each frame is drawn,
 * the finished picture (its effects and all, as it's shown) is shrunk on
 * the GPU (halved by a blit, then mipmapped down to about 64 pixels across,
 * each pixel the average of all those it covers, so the painting's strokes
 * don't alias in and out) and read back without waiting for it (a pixel
 * buffer and a fence, picked up a frame or two later). Each side's colour
 * is then a Gaussian-weighted average of that little picture's pixels
 * beside her: centred a little past her side, as wide as a quarter of her
 * height on the picture (times `spread`), and her own strip left out;
 * the overhead light's, the same above her head, nothing below it. A
 * few thousand multiply-adds on the CPU and a blit and a mipmap on the GPU.
 *
 * `'scene'` (ColourVolume): the scene's splats beside her in 3D, whether or
 * not they're on the picture, as games light a figure from their
 * surroundings (a light-probe volume): the splats binned into a grid of
 * their colour and how much of each cell they cover, and each frame a few
 * short rays from her to either side (and up, from her head) marched through it, compositing front
 * to back (the first thing there counts most, what's past it only as much
 * as shows through), each side's colour the average of its rays'. A ray
 * that reaches the end of its reach without being covered takes the rest
 * from the scene's average. The splats are sorted into coarse buckets
 * once, when the scene loads (one pass); the fine grid covers a cube round
 * her, made again from the buckets near her when she's walked far enough
 * that her rays would leave it (a few milliseconds). The splats' own
 * colours, before the picture's effects, and in an open scene most rays
 * meet nothing, so it's duller than the picture.
 */
import type { SplatData, Vec3 } from 'sploot';

/** How a light's colour goes over hers, as Photoshop's blend modes (the lightening ones first). */
export const LIGHT_BLENDS = ['lighten', 'screen', 'add', 'color-dodge', 'lighter-color', 'overlay', 'soft-light', 'hard-light', 'normal', 'multiply', 'color', 'luminosity'] as const;
export type LightBlend = typeof LIGHT_BLENDS[number];
export const LIGHT_BLEND_NAMES: Record<LightBlend, string> = {
  lighten: 'Lighten', screen: 'Screen', add: 'Add (linear dodge)', 'color-dodge': 'Colour dodge', 'lighter-color': 'Lighter colour',
  overlay: 'Overlay', 'soft-light': 'Soft light', 'hard-light': 'Hard light', normal: 'Normal', multiply: 'Multiply', color: 'Colour', luminosity: 'Luminosity',
};

/** One light, for a shader: `lightBlend(b, s, mode)`, the light's colour `s` over hers `b` (both 0-1) by LIGHT_BLENDS[mode]. */
export const LIGHT_BLEND_GLSL = /* glsl */ `
// Photoshop's Color blend: a's hue and saturation at b's lightness.
vec3 lightHueSat(vec3 a, vec3 b) {
  const vec3 W = vec3(0.3, 0.59, 0.11);
  float l = dot(b, W);
  vec3 r = a + (l - dot(a, W));
  float lo = min(r.r, min(r.g, r.b)), hi = max(r.r, max(r.g, r.b));
  if (lo < 0.0) r = l + (r - l) * l / max(l - lo, 1e-5);
  if (hi > 1.0) r = l + (r - l) * (1.0 - l) / max(hi - l, 1e-5);
  return r;
}
vec3 lightBlend(vec3 b, vec3 s, int mode) {
  const vec3 W = vec3(0.3, 0.59, 0.11);
  if (mode == 0) return max(b, s);                                          // lighten
  if (mode == 1) return 1.0 - (1.0 - b) * (1.0 - s);                        // screen
  if (mode == 2) return min(b + s, 1.0);                                    // add (linear dodge)
  if (mode == 3) return min(vec3(1.0), b / max(1.0 - s, vec3(1e-3)));       // colour dodge
  if (mode == 4) return dot(s, W) > dot(b, W) ? s : b;                      // lighter colour
  if (mode == 5) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));  // overlay
  if (mode == 6) {                                                          // soft light (W3C)
    vec3 d = mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(0.25, b));
    return mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (d - b), step(0.5, s));
  }
  if (mode == 7) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, s));  // hard light
  if (mode == 9) return b * s;                                              // multiply
  if (mode == 10) return lightHueSat(s, b);                                 // colour
  if (mode == 11) return lightHueSat(b, s);                                 // luminosity
  return s;                                                                 // normal
}
`;

/** About how many pixels across the shrunk picture is. */
const ACROSS = 64;

class SideSamples {
  /** The last picture read back (RGBA, its rows bottom first), and its size. */
  protected img: Uint8Array | null = null;
  protected w = 0;
  protected h = 0;

  /**
   * The picture's colour to one side of her, Gaussian-weighted: `cx`, `cy`
   * her middle and `half` her half-width, `sigma` the Gaussian's width,
   * all as shares of the picture's height (x from its left, y from its
   * top); `side` -1 for her left on the picture, 1 for her right. Centred
   * a Gaussian's width past her side, the pixels within her half-width of
   * her middle left out; null if none are on the picture.
   */
  side(cx: number, cy: number, half: number, sigma: number, side: -1 | 1): Vec3 | null {
    return this.patch(cx + side * (half + sigma), cy, sigma, (x) => side * (x - cx) >= half);
  }

  /**
   * The picture's colour above her, Gaussian-weighted: `cx`, `top` her
   * middle across and the top of her head, `sigma` as for `side`. Centred
   * a Gaussian's width above her head, nothing below it counted.
   */
  above(cx: number, top: number, sigma: number): Vec3 | null {
    return this.patch(cx, top - sigma, sigma, (_x, y) => y <= top);
  }

  /** The Gaussian-weighted average round (`mx`, `my`), `sigma` wide, of the pixels `keep` keeps (all in shares of the picture's height). */
  private patch(mx: number, my: number, sigma: number, keep: (x: number, y: number) => boolean): Vec3 | null {
    const img = this.img, w = this.w, h = this.h;
    if (!img) return null;
    // (In the little picture's pixels, its rows bottom first: its height is 1 in those shares.)
    const s = sigma * h, px0 = mx * h, py0 = (1 - my) * h;
    const x0 = Math.max(0, Math.floor(px0 - 2.5 * s)), x1 = Math.min(w - 1, Math.ceil(px0 + 2.5 * s));
    const y0 = Math.max(0, Math.floor(py0 - 2.5 * s)), y1 = Math.min(h - 1, Math.ceil(py0 + 2.5 * s));
    let r = 0, g = 0, b = 0, sum = 0;
    for (let y = y0; y <= y1; y++) {
      const dy = (y + 0.5 - py0) / s, sy = 1 - (y + 0.5) / h;
      for (let x = x0; x <= x1; x++) {
        if (!keep((x + 0.5) / h, sy)) continue;
        const dx = (x + 0.5 - px0) / s, wt = Math.exp(-0.5 * (dx * dx + dy * dy)), o = (y * w + x) * 4;
        r += wt * img[o]; g += wt * img[o + 1]; b += wt * img[o + 2]; sum += wt;
      }
    }
    return sum > 1e-3 ? [r / sum / 255, g / sum / 255, b / sum / 255] : null;
  }

}

export class WebGPUSides extends SideSamples {
  private read?: GPUBuffer;

  capture(p: WebGPUPipeline, image: WebGPUTarget) {
    const w = ACROSS, h = Math.max(1, Math.round(image.tex.height * w / image.tex.width));
    const down = p.target('picture lights', w, h, 'rgba8unorm');
    if (this.read && this.read.mapState !== 'unmapped') return;
    if (this.read?.size !== w * h * 4) {
      this.read?.destroy();
      this.read = p.device.createBuffer({ size: w * h * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
    const read = this.read;
    p.screen('blit', down, {}, { image: image.view });
    p.encoder.copyTextureToBuffer({ texture: down.tex }, { buffer: read, bytesPerRow: w * 4 }, [w, h]);
    // Wait until the renderer has submitted the frame before mapping.
    queueMicrotask(() => {
      if (read !== this.read) return;
      void read.mapAsync(GPUMapMode.READ).then(() => {
        this.img = new Uint8Array(read.getMappedRange()).slice();
        read.unmap();
        this.w = w;
        this.h = h;
      }).catch(error => { if (read === this.read) console.warn(error); });
    });
  }

  dispose() {
    this.read?.destroy();
    this.read = undefined;
  }
}

export class PictureSides extends SideSamples {
  private tex: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer;
  private pbo: WebGLBuffer;
  private fence: WebGLSync | null = null;
  private size = { w: 0, h: 0, levels: 0 };
  private pending = { w: 0, h: 0 };
  constructor(private gl: WebGL2RenderingContext) {
    super();
    this.fbo = gl.createFramebuffer()!;
    this.pbo = gl.createBuffer()!;
  }

  /**
   * Copies the picture on the canvas, shrunk, for reading back (if the last
   * copy has been read). Call with the canvas's framebuffer bound, after
   * the frame's drawn; leaves it bound.
   */
  capture(width: number, height: number) {
    const gl = this.gl;
    if (this.fence || width < 2 || height < 2) return;
    const w = width >> 1, h = height >> 1;
    const was = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    if (!this.tex || this.size.w !== w || this.size.h !== h) {
      if (this.tex) gl.deleteTexture(this.tex);
      this.tex = gl.createTexture()!;
      const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, w, h);
      this.size = { w, h, levels };
    }
    // (Halved by the blit: its linear filter, at exactly half, averages each 2×2.)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, w * 2, h * 2, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    // (Down to the level about ACROSS wide.)
    const level = Math.max(0, Math.min(this.size.levels - 1, Math.round(Math.log2(w / ACROSS))));
    const lw = Math.max(1, w >> level), lh = Math.max(1, h >> level);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, level);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, lw * lh * 4, gl.STREAM_READ);
    gl.readPixels(0, 0, lw, lh, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    this.pending = { w: lw, h: lh };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, was);
  }

  /** Picks up the copy once the GPU has made it (never waits). */
  poll() {
    const gl = this.gl;
    if (!this.fence) return;
    const st = gl.clientWaitSync(this.fence, 0, 0);
    if (st === gl.TIMEOUT_EXPIRED) return;
    gl.deleteSync(this.fence);
    this.fence = null;
    if (st === gl.WAIT_FAILED) return;
    const { w, h } = this.pending;
    if (!this.img || this.img.length !== w * h * 4) this.img = new Uint8Array(w * h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.img);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.w = w;
    this.h = h;
  }

  dispose() {
    const gl = this.gl;
    if (this.fence) gl.deleteSync(this.fence);
    if (this.tex) gl.deleteTexture(this.tex);
    gl.deleteFramebuffer(this.fbo);
    gl.deleteBuffer(this.pbo);
  }
}

/** The coarse index's buckets along the scene's longest side (at most). */
const BUCKETS = 64;
/** The fine grid's cells along each side. */
const CELLS = 48;

export class ColourVolume {
  private p: Float32Array;
  private col: Uint8Array;
  // The coarse index: the splats sorted by bucket (each bucket's run in `order`, from `start`).
  private lo: Vec3;
  private bucket: number;
  private bdims: [number, number, number];
  private start: Uint32Array;
  private order: Uint32Array;
  // The fine grid round the character: its corner, cell, and each cell's colour (0-1, r g b) and cover (0-1).
  private origin: Vec3 = [0, 0, 0];
  private cell = 1;
  private centre: Vec3 | null = null;
  private half = 0;
  private rgba = new Float32Array(CELLS * CELLS * CELLS * 4);
  /** The scene's average colour, for whatever a ray doesn't meet. */
  readonly average: Vec3;

  /**
   * The scene's splats, the first `end` (not its environment), indexed in
   * coarse buckets. The index spans `core` (the scene's centre and
   * radius, half again) if given, else the middle 99% of them along each
   * axis (a far floater doesn't stretch it).
   */
  constructor(data: SplatData, end: number, core?: { center: Vec3; radius: number }) {
    const p = (this.p = data.positions), col = (this.col = data.colors);
    let lo: Vec3, hi: Vec3;
    if (core) {
      const r = core.radius * 1.5;
      lo = [core.center[0] - r, core.center[1] - r, core.center[2] - r];
      hi = [core.center[0] + r, core.center[1] + r, core.center[2] + r];
    } else {
      // (From a sample of them: the 0.5% and 99.5% points along each axis.)
      const n = Math.min(end, 50000), step = Math.max(1, Math.floor(end / n));
      const axis = [0, 1, 2].map((a) => {
        const v: number[] = [];
        for (let i = 0; i < end; i += step) v.push(p[i * 3 + a]);
        v.sort((x, y) => x - y);
        return [v[Math.floor(v.length * 0.005)] ?? 0, v[Math.floor(v.length * 0.995)] ?? 1];
      });
      lo = [axis[0][0], axis[1][0], axis[2][0]];
      hi = [axis[0][1], axis[1][1], axis[2][1]];
    }
    const ext = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-3);
    this.lo = lo;
    this.bucket = ext / BUCKETS;
    const bd = (this.bdims = [0, 1, 2].map((a) => Math.max(1, Math.ceil((hi[a] - lo[a]) / this.bucket))) as [number, number, number]);
    // (A counting sort: each splat's bucket, how many in each, then each one's place.)
    const of = new Int32Array(end), count = new Uint32Array(bd[0] * bd[1] * bd[2] + 1);
    let ar = 0, ag = 0, ab = 0, aw = 0;
    for (let i = 0; i < end; i++) {
      const a = col[i * 4 + 3] / 255;
      ar += a * col[i * 4]; ag += a * col[i * 4 + 1]; ab += a * col[i * 4 + 2]; aw += a;
      const x = Math.floor((p[i * 3] - lo[0]) / this.bucket), y = Math.floor((p[i * 3 + 1] - lo[1]) / this.bucket), z = Math.floor((p[i * 3 + 2] - lo[2]) / this.bucket);
      if (x < 0 || y < 0 || z < 0 || x >= bd[0] || y >= bd[1] || z >= bd[2]) { of[i] = -1; continue; }
      const b = (z * bd[1] + y) * bd[0] + x;
      of[i] = b;
      count[b + 1]++;
    }
    for (let b = 1; b < count.length; b++) count[b] += count[b - 1];
    this.start = count;
    const fill = count.slice(0, -1), order = new Uint32Array(count[count.length - 1]);
    for (let i = 0; i < end; i++) if (of[i] >= 0) order[fill[of[i]]++] = i;
    this.order = order;
    this.average = aw > 0 ? [ar / aw / 255, ag / aw / 255, ab / aw / 255] : [0.5, 0.5, 0.5];
  }

  /**
   * The fine grid, made again round `at` if a ray out to `reach` from it
   * would leave the one there (twice the reach each way, so she can walk
   * as far again before it's made again), from the splats in the buckets
   * it overlaps.
   */
  private cover(at: Vec3, reach: number) {
    const c = this.centre;
    if (c && Math.abs(reach * 2 - this.half) < reach * 0.2 &&
      Math.max(Math.abs(at[0] - c[0]), Math.abs(at[1] - c[1]), Math.abs(at[2] - c[2])) < this.half - reach) return;
    const half = (this.half = reach * 2);
    this.centre = [...at];
    this.cell = (2 * half) / CELLS;
    const o: Vec3 = (this.origin = [at[0] - half, at[1] - half, at[2] - half]);
    const acc = this.rgba.fill(0), p = this.p, col = this.col, bd = this.bdims, B = this.bucket, lo = this.lo;
    const b0 = [0, 1, 2].map((a) => Math.max(0, Math.floor((o[a] - lo[a]) / B)));
    const b1 = [0, 1, 2].map((a) => Math.min(bd[a] - 1, Math.floor((o[a] + 2 * half - lo[a]) / B)));
    for (let bz = b0[2]; bz <= b1[2]; bz++) for (let by = b0[1]; by <= b1[1]; by++) for (let bx = b0[0]; bx <= b1[0]; bx++) {
      const b = (bz * bd[1] + by) * bd[0] + bx;
      for (let k = this.start[b]; k < this.start[b + 1]; k++) {
        const i = this.order[k];
        const x = Math.floor((p[i * 3] - o[0]) / this.cell), y = Math.floor((p[i * 3 + 1] - o[1]) / this.cell), z = Math.floor((p[i * 3 + 2] - o[2]) / this.cell);
        if (x < 0 || y < 0 || z < 0 || x >= CELLS || y >= CELLS || z >= CELLS) continue;
        const a = col[i * 4 + 3] / 255, w = a / 255, q = ((z * CELLS + y) * CELLS + x) * 4;
        acc[q] += w * col[i * 4]; acc[q + 1] += w * col[i * 4 + 1]; acc[q + 2] += w * col[i * 4 + 2]; acc[q + 3] += a;
      }
    }
    // Each cell's colour, and how much it covers: as if its splats' opacities
    // stacked (a surface's dozens of them: all of it; a stray floater: a little).
    for (let q = 0; q < acc.length; q += 4) {
      const w = acc[q + 3];
      if (w <= 0) continue;
      acc[q] /= w; acc[q + 1] /= w; acc[q + 2] /= w;
      acc[q + 3] = 1 - Math.exp(-0.5 * w);
    }
  }

  /** A cell's colour and cover, premultiplied, blended between the eight cells round a point. */
  private at(x: number, y: number, z: number, out: Float32Array) {
    const c = this.rgba;
    const fx = (x - this.origin[0]) / this.cell - 0.5, fy = (y - this.origin[1]) / this.cell - 0.5, fz = (z - this.origin[2]) / this.cell - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
    const tx = fx - x0, ty = fy - y0, tz = fz - z0;
    out.fill(0);
    for (let k = 0; k < 8; k++) {
      const xi = x0 + (k & 1), yi = y0 + ((k >> 1) & 1), zi = z0 + (k >> 2);
      if (xi < 0 || yi < 0 || zi < 0 || xi >= CELLS || yi >= CELLS || zi >= CELLS) continue;
      const w = (k & 1 ? tx : 1 - tx) * ((k >> 1) & 1 ? ty : 1 - ty) * (k >> 2 ? tz : 1 - tz);
      const o = ((zi * CELLS + yi) * CELLS + xi) * 4, a = c[o + 3] * w;
      out[0] += c[o] * a; out[1] += c[o + 1] * a; out[2] += c[o + 2] * a; out[3] += a;
    }
  }

  private tmp = new Float32Array(4);

  /** The colour seen from `from` along `dir` (a unit vector), out to `reach`: front to back, the rest the scene's average. */
  ray(from: Vec3, dir: Vec3, reach: number): Vec3 {
    this.cover(from, reach);
    const step = this.cell * 0.75, s = this.tmp;
    let t = step * 0.5, T = 1, r = 0, g = 0, b = 0;
    while (t < reach && T > 0.02) {
      this.at(from[0] + dir[0] * t, from[1] + dir[1] * t, from[2] + dir[2] * t, s);
      if (s[3] > 1e-4) {
        // (The cell's cover over a step's length of it.)
        const a = 1 - Math.pow(1 - Math.min(s[3], 0.999), step / this.cell);
        const k = (T * a) / s[3];
        r += s[0] * k; g += s[1] * k; b += s[2] * k;
        T *= 1 - a;
      }
      t += step;
    }
    return [r + T * this.average[0], g + T * this.average[1], b + T * this.average[2]];
  }

  /**
   * What's seen to one side: the average of five rays in a cone round
   * `side` (straight out, turned 25° either way about `up`, and tilted 20°
   * up and down), from `from`.
   */
  side(from: Vec3, side: Vec3, up: Vec3, reach: number): Vec3 {
    const f = cross(up, side);  // (forward or back: the turn's axis is up)
    const dirs: Vec3[] = [side];
    for (const s of [-1, 1]) {
      const a = (25 * Math.PI) / 180 * s;
      dirs.push(norm(add(scale(side, Math.cos(a)), scale(f, Math.sin(a)))));
      const e = (20 * Math.PI) / 180 * s;
      dirs.push(norm(add(scale(side, Math.cos(e)), scale(up, Math.sin(e)))));
    }
    const out: Vec3 = [0, 0, 0];
    for (const d of dirs) {
      const c = this.ray(from, d, reach);
      out[0] += c[0] / dirs.length; out[1] += c[1] / dirs.length; out[2] += c[2] / dirs.length;
    }
    return out;
  }
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
