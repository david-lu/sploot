import { COV_SCALE, type PackedSplats } from './pack';
import { paperFrag, paperVert, strokeFrag, strokeVert } from './shaders';
import type { BrushSettings } from './types';

const SHAPES: Record<string, number> = { flat: 0, round: 1, comet: 2, splat: 3, watercolor: 4, pencil: 5 };

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`sploot: shader compile failed\n${log}`);
  }
  return s;
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aCorner');
  gl.bindAttribLocation(p, 1, 'aIndex');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`sploot: program link failed\n${gl.getProgramInfoLog(p)}`);
  }
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i)!;
    const name = info.name.replace(/\[0\]$/, '');
    uniforms[name] = gl.getUniformLocation(p, info.name);
  }
  return { program: p, u: uniforms };
}

export interface FrameParams {
  view: Float32Array;
  proj: Float32Array;
  width: number;
  height: number;
  brush: BrushSettings;
  /** Multiplies every px-valued brush setting (device pixel ratio). */
  pxScale: number;
  background: [number, number, number];
  grain: number;
}

export class StrokeRenderer {
  readonly gl: WebGL2RenderingContext;
  private stroke: ReturnType<typeof link>;
  private paper: ReturnType<typeof link>;
  private vao: WebGLVertexArrayObject;
  private paperVao: WebGLVertexArrayObject;
  private indexBuffer: WebGLBuffer;
  private texture: WebGLTexture;
  private count = 0;
  private drawCount = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: true });
    if (!gl) throw new Error('sploot: WebGL2 is not available');
    this.gl = gl;
    this.stroke = link(gl, strokeVert, strokeFrag);
    this.paper = link(gl, paperVert, paperFrag);

    const corners = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.indexBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.indexBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    this.paperVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.paperVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  setSplats(packed: PackedSplats, count: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, packed.width, packed.height, 0,
      gl.RGBA_INTEGER, gl.UNSIGNED_INT, packed.data);
    this.count = count;
    const identity = new Uint32Array(count);
    for (let i = 0; i < count; i++) identity[i] = i;
    this.setOrder(identity);
  }

  setOrder(indices: Uint32Array) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, indices, gl.DYNAMIC_DRAW);
    this.drawCount = Math.min(indices.length, this.count);
  }

  render(f: FrameParams) {
    const gl = this.gl;
    gl.viewport(0, 0, f.width, f.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    // Paper.
    gl.disable(gl.BLEND);
    gl.useProgram(this.paper.program);
    gl.uniform3fv(this.paper.u.uColor, f.background);
    gl.uniform1f(this.paper.u.uGrain, f.grain);
    gl.uniform2f(this.paper.u.uViewport, f.width, f.height);
    gl.bindVertexArray(this.paperVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (!this.drawCount) return;

    // Strokes, back to front, premultiplied "over".
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const { u, program } = this.stroke;
    const b = f.brush;
    const s = f.pxScale;
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(u.uSplats, 0);
    gl.uniformMatrix4fv(u.uView, false, f.view);
    gl.uniformMatrix4fv(u.uProj, false, f.proj);
    gl.uniform2f(u.uFocal, (f.proj[0] * f.width) / 2, (f.proj[5] * f.height) / 2);
    gl.uniform2f(u.uViewport, f.width, f.height);
    gl.uniform1f(u.uCovScale, 1 / COV_SCALE);

    const sizes = new Float32Array(8);
    const n = Math.min(b.brushSizes.length, 8);
    for (let i = 0; i < n; i++) sizes[i] = Math.max(b.brushSizes[i], 0.1) * s;
    gl.uniform1fv(u.uSizes, sizes);
    gl.uniform1i(u.uSizeCount, n);
    gl.uniform1f(u.uThickness, b.thickness);
    gl.uniform1f(u.uThicknessJitter, b.thicknessJitter);
    gl.uniform1f(u.uMinWidth, b.minWidth * s);
    gl.uniform1f(u.uMaxWidth, Math.max(b.maxWidth, b.minWidth) * s);
    gl.uniform1f(u.uLength, b.length);
    gl.uniform1f(u.uMinAspect, b.minAspect);
    gl.uniform1f(u.uMaxLength, b.maxLength * s);
    gl.uniform1f(u.uAngleJitter, b.angleJitter);
    gl.uniform1f(u.uHatch, b.hatch);
    gl.uniform1f(u.uHatchAngle, b.hatchAngle);
    gl.uniform1f(u.uBend, b.bend);
    gl.uniform1f(u.uRoughness, b.roughness);
    gl.uniform1f(u.uOpacity, b.opacity);
    gl.uniform1f(u.uOpacityGamma, b.opacityGamma);
    gl.uniform1f(u.uColorJitter, b.colorJitter);
    gl.uniform1f(u.uSaturation, b.saturation);
    gl.uniform1i(u.uShape, SHAPES[b.shape] ?? 0);
    gl.uniform1i(u.uRoundShape, b.roundShape ? SHAPES[b.roundShape] ?? -1 : -1);
    gl.uniform1i(u.uLongShape, b.longShape ? SHAPES[b.longShape] ?? -1 : -1);
    gl.uniform1f(u.uRoundShare, b.roundShare);
    gl.uniform1f(u.uLongShare, b.longShare);
    gl.uniform1f(u.uPencilWidth, Math.max(b.pencilWidth, 0.3) * s);
    gl.uniform1f(u.uPencilColor, b.pencilColor);
    gl.uniform1f(u.uWash, b.wash);
    gl.uniform1f(u.uRim, b.rim);
    gl.uniform1f(u.uBristles, b.bristles);
    gl.uniform1f(u.uBristleDensity, b.bristleDensity);
    gl.uniform1f(u.uDryness, b.dryness);
    gl.uniform1f(u.uImpasto, b.impasto);
    gl.uniform1f(u.uSoftness, b.softness);

    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.drawCount);
    gl.bindVertexArray(null);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteTexture(this.texture);
    gl.deleteBuffer(this.indexBuffer);
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.paperVao);
    gl.deleteProgram(this.stroke.program);
    gl.deleteProgram(this.paper.program);
  }
}
