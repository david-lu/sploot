import type { FrameParams, WebGPUPipeline, WebGPUTarget, Vec3 } from 'sploot';
import type { CollisionGrid } from './collision';

/**
 * The collision's smooth surface (see CollisionGrid.field) drawn over the
 * finished picture, for debugging: what faces up green, down blue, the rest
 * grey, as the light falls on it. One quad per instance, from
 * CollisionGrid.faces: the voxel edge it crosses (aEdge: x | y << 16, z |
 * axis << 16 | out << 18), and its four vertices, one in each cell round
 * the edge (aVerts: 12 bits each, 4 per axis of the cell), the corner from
 * gl_VertexID. Shaded flat, its normal from the picture's derivatives.
 */
const voxelVert = /* glsl */ `#version 300 es
layout(location = 1) in uvec4 aQuad;
uniform mat4 uView, uProj;
uniform vec3 uOrigin;
uniform float uVoxel;
out vec3 vWorld;
flat out vec3 vOut;
void main() {
  uvec3 e = uvec3(aQuad.x & 0xffffu, aQuad.x >> 16, aQuad.y & 0xffffu);
  int axis = int((aQuad.y >> 16) & 3u);
  float out_ = ((aQuad.y >> 18) & 1u) == 1u ? 1.0 : -1.0;
  // The strip's corners round the edge, in turn: 0, 1, 3, 2.
  int j = gl_VertexID == 2 ? 3 : gl_VertexID == 3 ? 2 : gl_VertexID;
  uint packed = j < 2 ? (aQuad.z >> (12 * j)) : (aQuad.w >> (12 * (j - 2)));
  vec3 off = vec3(float(packed & 15u), float((packed >> 4) & 15u), float((packed >> 8) & 15u)) / 15.0;
  int ab = (axis + 1) % 3, ac = (axis + 2) % 3;
  vec3 cell = vec3(e);
  cell[ab] -= (j == 0 || j == 3) ? 1.0 : 0.0;
  cell[ac] -= (j == 0 || j == 1) ? 1.0 : 0.0;
  vec3 world = uOrigin + (cell + 0.5 + off) * uVoxel;
  vWorld = world;
  vec3 o = vec3(0.0);
  o[axis] = out_;
  vOut = o;
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;
const voxelFrag = /* glsl */ `#version 300 es
precision highp float;
in vec3 vWorld;
flat in vec3 vOut;
uniform mat4 uView;
uniform vec3 uUp;
out vec4 outColor;
void main() {
  vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  if (dot(n, vOut) < 0.0) n = -n;
  // Seen from behind, it's inside the solid: not drawn.
  vec3 eye = -transpose(mat3(uView)) * uView[3].xyz;
  if (dot(n, eye - vWorld) <= 0.0) discard;
  float facing = dot(n, uUp);
  vec3 col = facing > 0.5 ? vec3(0.35, 0.78, 0.42) : facing < -0.5 ? vec3(0.38, 0.5, 0.8) : vec3(0.72, 0.68, 0.62);
  // A little light from over one shoulder, so its shape reads.
  vec3 side = normalize(cross(uUp, vec3(0.31, 0.47, 0.83)));
  float lit = 0.72 + 0.28 * dot(n, normalize(uUp + 0.6 * side));
  outColor = vec4(col * lit * 0.8, 0.8);
}`;

export class VoxelOverlay {
  private gl: WebGL2RenderingContext;
  private prog: { program: WebGLProgram; u: Record<string, WebGLUniformLocation | null> } | null = null;
  private mesh: { vao: WebGLVertexArrayObject; buf: WebGLBuffer; count: number; grid: CollisionGrid } | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
  }

  /** The grid to draw (null: none). */
  set(grid: CollisionGrid | null) {
    const gl = this.gl;
    if (this.mesh?.grid === grid) return;
    if (this.mesh) {
      gl.deleteBuffer(this.mesh.buf);
      gl.deleteVertexArray(this.mesh.vao);
      this.mesh = null;
    }
    if (!grid || !grid.faces.length) return;
    const vao = gl.createVertexArray()!, buf = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, grid.faces, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.mesh = { vao, buf, count: grid.faces.length / 4, grid };
  }

  /** Over the canvas (its framebuffer), with its own depth. */
  draw(view: Float32Array, proj: Float32Array, width: number, height: number, up: [number, number, number]) {
    const gl = this.gl, m = this.mesh;
    if (!m) return;
    const { program, u } = (this.prog ??= link(gl));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(program);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    gl.uniform3fv(u.uOrigin, m.grid.origin);
    gl.uniform1f(u.uVoxel, m.grid.voxel);
    const l = Math.hypot(...up) || 1;
    gl.uniform3f(u.uUp, up[0] / l, up[1] / l, up[2] / l);
    gl.bindVertexArray(m.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, m.count);
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
  }

  dispose() {
    this.set(null);
    if (this.prog) this.gl.deleteProgram(this.prog.program);
    this.prog = null;
  }
}

function link(gl: WebGL2RenderingContext) {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, voxelVert], [gl.FRAGMENT_SHADER, voxelFrag]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`monet: voxel shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
    gl.deleteShader(s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`monet: voxel program: ${gl.getProgramInfoLog(p)}`);
  const u: Record<string, WebGLUniformLocation | null> = {};
  for (const name of ['uView', 'uProj', 'uOrigin', 'uUp', 'uVoxel']) u[name] = gl.getUniformLocation(p, name);
  return { program: p, u };
}

/** Same packed collision grid and shader as the WebGL overlay. */
export class WebGPUVoxels {
  private current?: CollisionGrid;
  private mesh?: GPUBuffer;

  draw(p: WebGPUPipeline, f: FrameParams, image: WebGPUTarget, grid: CollisionGrid | null, up: Vec3) {
    if (this.current !== grid) this.dispose();
    if (!grid?.faces.length) return;
    if (!this.mesh) {
      this.mesh = p.device.createBuffer({ size: grid.faces.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      p.device.queue.writeBuffer(this.mesh, 0, grid.faces as Uint32Array<ArrayBuffer>);
      this.current = grid;
    }
    const target = p.target('collision overlay', f.width, f.height, 'rgba8unorm');
    p.screen('blit', target, {}, { image: image.view });
    const depth = p.target('collision depth', f.width, f.height, 'depth24plus');
    const pass = p.pass([target], true, depth, true);
    const norm = Math.hypot(...up) || 1;
    p.render('voxel', [target.tex.format], {
      uView: f.view, uProj: f.proj, uUp: up.map(x => x / norm), uOrigin: grid.origin, uVoxel: grid.voxel,
    }, {}, 'over', 'write', [{ arrayStride: 16, stepMode: 'instance', attributes: [
      { shaderLocation: 1, offset: 0, format: 'uint32x4' },
    ] }])(pass);
    pass.setVertexBuffer(0, this.mesh);
    pass.draw(4, grid.faces.length / 4);
    pass.end();
    return target;
  }

  dispose() {
    this.mesh?.destroy();
    this.current = this.mesh = undefined;
  }
}
