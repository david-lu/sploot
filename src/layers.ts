/**
 * Layers: triangles drawn in among the splats (a character, a prop).
 *
 * The strokes are drawn in depth order with no depth of their own, so a
 * layer can't simply depth-test against them. Instead each of its parts is
 * sorted among the splats as one item, by its centre: the renderer finds
 * where that depth falls in the splats' current order and draws the part
 * there, between the strokes behind it and those in front. Moving a part
 * needs no new sort, only a new place in the order. A part is all in front
 * of or all behind each splat, so split something big (a character) into a
 * few parts (feet, legs, body, arms, head) that are each sorted on their own.
 *
 * Between them, the parts hide each other by an ordinary depth buffer. Each
 * frame the renderer draws all of them into it first (colour off), then each
 * one's colour at its place in the order, where it is the front part.
 *
 * Where a part goes in the order is found in the frame it's drawn: a binary
 * search over the order, on the CPU for the worker's sort (it has the order
 * and the splats' centres), on the GPU for the GPU sort's (read back at once).
 */

/** Shared by the parts in one pass of one frame. */
export interface LayerDrawContext {
  gl: WebGL2RenderingContext;
  /** Column-major view and projection matrices, as the splats are drawn with. */
  view: Float32Array;
  proj: Float32Array;
  /** The target's size, px (the render resolution, not always the canvas's). */
  width: number;
  height: number;
  /**
   * 'depth': the depth pre-pass (colour writes are off); 'color': the part's
   * colour. Draw the same triangles either way. 'over': what goes over the
   * whole layer (see Layer.over).
   */
  pass: 'depth' | 'color' | 'over';
  /**
   * While the strokes are animated (see Viewer.setAnimation), this frame's
   * step, a new one `fps` times a second, for a layer to boil in time with
   * them; null when they're still.
   */
  boil: number | null;
}

/**
 * Native WebGPU drawing for a layer. Use depthStencil and targets when
 * creating the render pipeline. The depth pass has no colour attachment.
 * In the colour and overlay passes output premultiplied RGBA.
 *
 * For a GL clip position p from proj * view, emit
 * vec4f(p.x, -p.y, (p.z + p.w) * 0.5, p.w) to match the offscreen target.
 * The viewport already maps depth into the layer range. Leave the pass open.
 */
export interface WebGPULayerDrawContext extends Omit<LayerDrawContext, 'gl'> {
  device: GPUDevice;
  encoder: GPURenderPassEncoder;
  frontToBack: boolean;
  depthStencil: GPUDepthStencilState;
  targets: GPUColorTargetState[];
}

/** What a layer is handed before anything of the frame is drawn (see Layer.splats). */
export interface LayerFrameContext {
  gl: WebGL2RenderingContext;
  /** Column-major view and projection matrices, as the splats are drawn with. */
  view: Float32Array;
  proj: Float32Array;
  /** The target's size, px (the render resolution, not always the canvas's). */
  width: number;
  height: number;
  /** The strokes' animation step, as LayerDrawContext's (null while still). */
  boil: number | null;
  /**
   * The scene's elongation ranks: entry k is the share of the scene's
   * splats whose elongation (largest / middle axis) is below
   * 1000^((k + 0.5) / RANK_TABLE), for a layer's splats to rank theirs
   * against (rules on rank pick the same brushes for them as for the scene's).
   */
  ranks: Float32Array;
}

/** Commands recorded here run before the renderer sorts the layer's splats.
 * End any passes you open, and leave the encoder for the viewer to submit. */
export interface WebGPULayerFrameContext extends Omit<LayerFrameContext, 'gl'> {
  device: GPUDevice;
  encoder: GPUCommandEncoder;
}

/** A layer-owned rgba32uint texture in packSplats layout, with TEXTURE_BINDING. */
export interface WebGPULayerSplats {
  texture: GPUTexture;
  count: number;
}

/** Entries in LayerFrameContext.ranks. */
export const RANK_TABLE = 64;

/**
 * Splats of a layer's own (see Layer.splats): packed as the scene's are
 * (see packSplats: RGBA32UI, TEX_WIDTH texels a row, two a splat, world
 * space), `count` of them.
 */
export interface LayerSplats {
  texture: WebGLTexture;
  count: number;
}

/**
 * Triangles to draw among the splats. The renderer binds the framebuffer and
 * sets the viewport, blending, depth test and colour mask before each `draw`;
 * the layer binds its own program, vertex array and textures and leaves the
 * rest alone. Its fragment shader writes premultiplied colour (alpha 1 for
 * something solid), and its depth comes from gl_Position as usual.
 */
export interface Layer {
  /** Native depth and colour draws, interleaved with WebGPU strokes. */
  drawWebGPU?(part: number, ctx: WebGPULayerDrawContext): void;
  /** Optional single depth draw for the first count parts on WebGPU. */
  drawDepthWebGPU?(count: number, ctx: WebGPULayerDrawContext): void;
  /** Supply native packed splats, sorted and painted like Layer.splats. */
  splatsWebGPU?(ctx: WebGPULayerFrameContext): WebGPULayerSplats | null;
  /** Optional overlay at the nearest part, as for over() on WebGL2. */
  overWebGPU?(ctx: WebGPULayerDrawContext): void;
  /** Optional skinned geometry for the WebGPU renderer. */
  webgpu?(frame: import('./renderer').FrameParams): import('./webgpu/models').WebGPUModel | null;
  /** Forget context-owned handles. Recreate them lazily on the next draw. */
  contextLost?(): void;
  /** Drawn at all (default true). */
  visible?: boolean;
  /**
   * Each part's centre, world units, x y z after each other: read each frame
   * (the part count with it). The part is sorted among the splats by it.
   */
  centers(): ArrayLike<number>;
  /**
   * How much nearer than its centre each part is sorted, world units
   * (optional; default 0): what's just in front of its centre then stays
   * behind it. For a part that stands on something (feet on the ground,
   * whose strokes would otherwise cover the front of the foot).
   */
  nearer?(): ArrayLike<number>;
  /** Draw this part on WebGL2. Omit for WebGPU-only layers. */
  draw?(part: number, ctx: LayerDrawContext): void;
  /**
   * Optional single depth submission for parts 0 through count - 1.
   * The renderer may truncate the layer at MAX_LAYER_PARTS. Colour
   * is still drawn part by part in splat order.
   */
  drawDepth?(count: number, ctx: LayerDrawContext): void;
  /**
   * Splats of its own (optional), painted as the scene's are: picked a
   * brush by the same rules, sized, jittered and animated the same, drawn
   * as plain Gaussians in splat mode. They're sorted among themselves and
   * drawn together at the layer's place among the strokes, in front of its
   * parts (at its nearest part's place). Called once a frame before
   * anything is drawn; the layer may draw offscreen to make them (it binds
   * its own framebuffer, viewport and state; the renderer sets them again
   * after). Null: none this frame. Their colour is their own: they don't
   * take the Gaussian render's (colour sampling) or its crease shading.
   */
  splats?(ctx: LayerFrameContext): LayerSplats | null;
  /**
   * What goes over the whole layer (optional), its parts and its own splats
   * both: lines, say. Drawn once a frame, at the layer's nearest part's
   * place, just after its splats (front to back, just before them), with
   * its parts' depth test (less or equal, in the same depth range: see
   * draw), so drawing its triangles again lands on its front surface.
   * Premultiplied colour, blended as the parts are.
   */
  over?(ctx: LayerDrawContext): void;
  /** Free layer-owned resources (called by the viewer when the layer is removed or the viewer disposed). */
  dispose?(): void;
}

/** The most parts drawn in a frame, all layers together (the rest aren't drawn). */
export const MAX_LAYER_PARTS = 256;

/** Triangles with a colour per vertex. */
export interface MeshGeometry {
  /** x y z per vertex. */
  positions: Float32Array;
  /** x y z per vertex (unit length). */
  normals: Float32Array;
  /** r g b per vertex, 0-1; or one colour for all. */
  colors: Float32Array | [number, number, number];
  /** Three per triangle. */
  indices: Uint16Array | Uint32Array;
}

interface MeshPart {
  geometry: MeshGeometry;
  /** Column-major model matrix. */
  matrix: Float32Array;
  /** Centre of the geometry's bounding box, model space. */
  local: [number, number, number];
  visible: boolean;
  gpu: { vao: WebGLVertexArrayObject; bufs: WebGLBuffer[]; count: number; type: number } | null;
}

const meshVert = /* glsl */ `#version 300 es
in vec3 aPos;
in vec3 aNormal;
in vec3 aColor;
uniform mat4 uModel;
uniform mat4 uView;
uniform mat4 uProj;
out vec3 vNormal;
out vec3 vColor;
void main() {
  mat4 mv = uView * uModel;
  // (Normals by the model-view matrix: right for rotation and uniform scale.)
  vNormal = mat3(mv) * aNormal;
  vColor = aColor;
  gl_Position = uProj * mv * vec4(aPos, 1.0);
}
`;

const meshFrag = /* glsl */ `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vColor;
uniform vec3 uLight;    // view space, unit
uniform float uAmbient;
out vec4 o;
void main() {
  vec3 n = normalize(vNormal);
  float lit = uAmbient + (1.0 - uAmbient) * max(dot(n, uLight), 0.0);
  o = vec4(vColor * lit, 1.0);
}
`;

/**
 * A layer of plain lit meshes, each part with its own model matrix (rigid
 * parts: a jointed figure, a prop). Lit from the camera's upper left.
 */
export class MeshLayer implements Layer {
  visible = true;
  /** Share of the light that reaches surfaces facing away from it (0-1). */
  ambient = 0.45;
  /** Light direction, view space (toward the light). */
  light: [number, number, number] = [-0.4, 0.75, 0.55];
  private parts: MeshPart[] = [];
  private gl: WebGL2RenderingContext | null = null;
  private prog: { program: WebGLProgram; u: Record<string, WebGLUniformLocation | null> } | null = null;
  private lastPass?: LayerDrawContext;
  private centerBuf = new Float32Array(0);

  /** Add a part; returns its index. `matrix` defaults to the identity. */
  addPart(geometry: MeshGeometry, matrix?: Float32Array): number {
    const p = geometry.positions;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p[i + k]);
        hi[k] = Math.max(hi[k], p[i + k]);
      }
    }
    const local: [number, number, number] = p.length ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] : [0, 0, 0];
    const m = new Float32Array(16);
    if (matrix) m.set(matrix); else m.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    this.parts.push({ geometry, matrix: m, local, visible: true, gpu: null });
    return this.parts.length - 1;
  }

  /** Set part `i`'s model matrix (column-major; copied). */
  setMatrix(i: number, matrix: ArrayLike<number>) {
    this.parts[i].matrix.set(matrix);
  }

  /** Show or hide part `i`. */
  setPartVisible(i: number, on: boolean) {
    this.parts[i].visible = on;
  }

  /** CPU geometry and transforms for the WebGPU depth and colour passes. */
  get meshes(): readonly Pick<MeshPart, 'geometry' | 'matrix' | 'visible'>[] {
    return this.parts;
  }

  get partCount() {
    return this.parts.length;
  }

  centers(): ArrayLike<number> {
    if (this.centerBuf.length !== this.parts.length * 3) this.centerBuf = new Float32Array(this.parts.length * 3);
    const c = this.centerBuf;
    this.parts.forEach((p, i) => {
      const m = p.matrix, [x, y, z] = p.local;
      c[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
      c[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      c[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    });
    return c;
  }

  draw(part: number, ctx: LayerDrawContext) {
    const p = this.parts[part];
    if (!p || !p.visible || !p.geometry.indices.length) return;
    const gl = ctx.gl;
    if (this.gl !== gl) {
      this.dispose();
      this.gl = gl;
    }
    const prog = (this.prog ??= link(gl, meshVert, meshFrag));
    const g = (p.gpu ??= this.upload(gl, p.geometry));
    gl.useProgram(prog.program);
    gl.uniformMatrix4fv(prog.u.uModel, false, p.matrix);
    if (this.lastPass !== ctx) {
      gl.uniformMatrix4fv(prog.u.uView, false, ctx.view);
      gl.uniformMatrix4fv(prog.u.uProj, false, ctx.proj);
      const [lx, ly, lz] = this.light, l = Math.hypot(lx, ly, lz) || 1;
      gl.uniform3f(prog.u.uLight, lx / l, ly / l, lz / l);
      gl.uniform1f(prog.u.uAmbient, this.ambient);
      this.lastPass = ctx;
    }
    gl.bindVertexArray(g.vao);
    gl.drawElements(gl.TRIANGLES, g.count, g.type, 0);
    gl.bindVertexArray(null);
  }

  private upload(gl: WebGL2RenderingContext, geo: MeshGeometry) {
    const n = geo.positions.length / 3;
    let colors = geo.colors;
    if (!(colors instanceof Float32Array)) {
      const c = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) c.set(colors, i * 3);
      colors = c;
    }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const bufs = [geo.positions, geo.normals, colors].map((data, loc) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
      return b;
    });
    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    bufs.push(ib);
    const type = geo.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    return { vao, bufs, count: geo.indices.length, type };
  }

  contextLost() { this.dispose(); }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    for (const p of this.parts) {
      if (!p.gpu) continue;
      gl.deleteVertexArray(p.gpu.vao);
      for (const b of p.gpu.bufs) gl.deleteBuffer(b);
      p.gpu = null;
    }
    if (this.prog) gl.deleteProgram(this.prog.program);
    this.prog = null;
    this.lastPass = undefined;
    this.gl = null;
  }
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`sploot: mesh shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
    gl.deleteShader(s);
  }
  // Attributes at fixed places (the VAO's): position, normal, colour.
  ['aPos', 'aNormal', 'aColor'].forEach((name, i) => gl.bindAttribLocation(p, i, name));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`sploot: mesh program: ${gl.getProgramInfoLog(p)}`);
  const u: Record<string, WebGLUniformLocation | null> = {};
  for (const name of ['uModel', 'uView', 'uProj', 'uLight', 'uAmbient']) u[name] = gl.getUniformLocation(p, name);
  return { program: p, u };
}

/** A box `sx` × `sy` × `sz` centred on the origin, flat-shaded, one colour. */
export function boxGeometry(sx: number, sy: number, sz: number, color: [number, number, number]): MeshGeometry {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  // Each face: its normal and two axes along it (u × v = n, so the corners go round counter-clockwise).
  const faces: [number[], number[], number[]][] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ];
  for (const [n, u, v] of faces) {
    const base = positions.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      positions.push((n[0] + a * u[0] + b * v[0]) * hx, (n[1] + a * u[1] + b * v[1]) * hy, (n[2] + a * u[2] + b * v[2]) * hz);
      normals.push(...n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), colors: color, indices: new Uint16Array(indices) };
}

/** A UV sphere of radius `r` centred on the origin, one colour. */
export function sphereGeometry(r: number, color: [number, number, number], segments = 16): MeshGeometry {
  const rings = Math.max(3, Math.round(segments / 2)), segs = Math.max(3, segments);
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  for (let i = 0; i <= rings; i++) {
    const t = (i / rings) * Math.PI;
    for (let j = 0; j <= segs; j++) {
      const p = (j / segs) * 2 * Math.PI;
      const n = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
      positions.push(n[0] * r, n[1] * r, n[2] * r);
      normals.push(...n);
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * (segs + 1) + j, b = a + segs + 1;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), colors: color, indices: new Uint16Array(indices) };
}
