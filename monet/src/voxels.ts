import type { CollisionGrid } from './collision';

/**
 * The collision's voxels drawn over the finished picture, for debugging:
 * floors (turned up) green, ceilings blue, walls grey. One exposed face per
 * instance, from CollisionGrid.faces: aIndex = (x | y << 16, z | face << 16 |
 * depth << 24), face 0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z; the quad's corner
 * from gl_VertexID. A floor's voxel is drawn down to the ground's surface in
 * it (depth, 0-255 of a voxel under its top: see CollisionGrid.floorDepth),
 * as the body stands on it: its top lowered, and its sides' top edges.
 */
const voxelVert = /* glsl */ `#version 300 es
layout(location = 1) in uvec2 aIndex;
uniform mat4 uView, uProj;
uniform vec3 uOrigin, uUp;
uniform float uVoxel;
uniform int uUpAxis;     // the axis the floors' depths are along
uniform float uUpSign;   // and which way up is along it
out vec3 vColor;
void main() {
  uvec3 c = uvec3(aIndex.x & 0xffffu, aIndex.x >> 16, aIndex.y & 0xffffu);
  int face = int((aIndex.y >> 16) & 0xffu), axis = face / 2;
  float depth = float(aIndex.y >> 24) / 255.0;
  float side = float(face - axis * 2);
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec3 p = axis == 0 ? vec3(side, q) : axis == 1 ? vec3(q.y, side, q.x) : vec3(q, side);
  if (p[uUpAxis] == (uUpSign > 0.0 ? 1.0 : 0.0)) p[uUpAxis] -= uUpSign * depth;
  vec3 n = vec3(0.0);
  n[axis] = side * 2.0 - 1.0;
  // Seen from behind, a face is inside the solid: not drawn (else a thin
  // floor's lowered top fights with its own underside).
  vec3 eye = -transpose(mat3(uView)) * uView[3].xyz;
  vec3 centre = uOrigin + (vec3(c) + 0.5 + 0.5 * n) * uVoxel;
  if (dot(n, eye - centre) <= 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  gl_Position = uProj * uView * vec4(uOrigin + (vec3(c) + p) * uVoxel, 1.0);
  float facing = dot(n, uUp);
  // Every other voxel a touch darker, so the grid reads.
  vec3 col = facing > 0.5 ? vec3(0.35, 0.78, 0.42) : facing < -0.5 ? vec3(0.38, 0.5, 0.8) : vec3(0.72, 0.68, 0.62) * (0.8 + 0.2 * abs(n.x));
  float parity = float((c.x + c.y + c.z) & 1u);
  vColor = col * (0.88 + 0.12 * parity);
}`;
const voxelFrag = /* glsl */ `#version 300 es
precision mediump float;
in vec3 vColor;
out vec4 outColor;
void main() {
  outColor = vec4(vColor * 0.8, 0.8);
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
    gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.mesh = { vao, buf, count: grid.faces.length / 2, grid };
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
    gl.uniform1i(u.uUpAxis, m.grid.upAxis);
    gl.uniform1f(u.uUpSign, m.grid.upSign);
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
  for (const name of ['uView', 'uProj', 'uOrigin', 'uUp', 'uVoxel', 'uUpAxis', 'uUpSign']) u[name] = gl.getUniformLocation(p, name);
  return { program: p, u };
}
