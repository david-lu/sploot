import { CELL_STEPS, WALL_AO_GLSL } from '../soar/src/wallAO';
import { WALL_BOUNCE } from './engine/wallBounce';

// A wall with its normal along X sees a perpendicular strip at Z = 0.25.
// The receiver is always in shadow. Only the strip can see the sun.
// Use a separate context so no test state reaches the game.
export function checkWallLight() {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  const program = gl.createProgram();
  function attach(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, '#version 300 es\n' + source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  attach(gl.VERTEX_SHADER, 'void main(){gl_Position=vec4(0,0,0,1);gl_PointSize=1.;}');
  attach(gl.FRAGMENT_SHADER, `
    precision highp float;
    #define USE_SHADOWMAP
    #define SHADOWMAP_TYPE_PCF
    #define NUM_DIR_LIGHT_SHADOWS 2
    #define CONCRETE_RELIEF
    uniform highp sampler3D tShelter;
    uniform highp sampler2DShadow directionalShadowMap[2];
    uniform mat4 directionalShadowMatrix[2];
    uniform sampler2D plaster;
    uniform float gap, range, cloud, castStrength;
    uniform vec3 beamDirection;
    const vec3 vWallExtent = vec3(4.), vConcrete = vec3(0.);
    const vec2 vWallX = vec2(1.,0.);
    const bool receiveShadow = true;
    const float brushwork = 0.;
    vec3 vShelter;
    out vec4 colour;
    float sunTransmission(vec3 p) { return cloud; }
    ${WALL_AO_GLSL}
    ${WALL_BOUNCE}
    void main() {
      vec3 n = vec3(1., 0., 0.);
      vShelter = vec3(0.5, 0.5, (1.5 + gap) / 4.);
      wallOcclusion(n, range);
      vec3 p = vec3(0.1, 0.5, 0.25 + gap);
      colour = vec4(wallBounce(p, n, range), texture(directionalShadowMap[1], p), 0., 1.);
    }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const u = key => gl.getUniformLocation(program, key);
  gl.uniform1i(u('wallMode'), 1);
  // A unit of its own. Left at 0 it would share one with the 3D shelter
  // grid, and WebGL draws nothing when two kinds of sampler share a unit.
  gl.uniform1i(u('plaster'), 2);
  gl.uniform1f(u('wallStrength'), 1);
  gl.uniform1f(u('wallReach'), 1.32);
  gl.uniform1f(u('castStrength'), 1);
  gl.uniformMatrix4fv(u('directionalShadowMatrix[1]'), false, [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  const cells = new Uint8Array(4 * 4 * 4 * 4);
  for (let i = 0; i < 64; i++) cells[4*i+3] = 128 + (1 - Math.floor(i / 16)) * CELL_STEPS;
  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 4, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, cells);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.uniform1iv(u('directionalShadowMap[0]'), [1, 1]);
  function sample(gap, depth, facing = 1, cloud = 1, range = 5) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT16, 1, 1, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_SHORT,
      new Uint16Array([depth * 65535]));
    gl.uniform1f(u('gap'), gap);
    gl.uniform1f(u('range'), range);
    gl.uniform1f(u('cloud'), cloud);
    gl.uniform3f(u('beamDirection'), 0, 0, facing);
    gl.drawArrays(gl.POINTS, 0, 1);
    const rgba = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    if (gl.getError() || rgba[1] || rgba[3] !== 255) throw Error('Expected a fully shaded receiver');
    return rgba[0];
  }
  const near = sample(0.25, 0.4), far = sample(0.6, 0.4), partial = sample(0.25, 0.4, 1, 0.5);
  if (!(near > far && far > 0 && near <= 128 && Math.abs(partial * 2 - near) <= 2)) return false;
  if (sample(0.25, 0.2) || sample(0.25, 0.4, -1) || sample(0.25, 0.4, 1, 1, 65)) return false;
  // Turning off the wash should leave the light alone. The shadow
  // slider, on the other hand, also affects the reflecting surface.
  gl.uniform1i(u('wallMode'), 0);
  if (sample(0.25, 0.4) !== near) return false;
  for (const [strength, remaining] of [[0, 1], [0.5, 0.25], [0.91, 0.0081]]) {
    gl.uniform1f(u('castStrength'), strength);
    const blocked = sample(0.25, 0.2);
    if (Math.abs(blocked - remaining * near) > 1 || sample(0.25, 0.2, 1, 0) !== blocked) return false;
  }
  return true;
}
