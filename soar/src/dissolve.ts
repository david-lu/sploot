import * as THREE from 'three';

export const dissolveRes = new THREE.Uniform(new THREE.Vector2(1, 1));

/** Where (m) Soar2's walls start and finish their change to the skyline shader. */
export const skylineBand = new THREE.Uniform(new THREE.Vector2(240, 465));

/** Anchor the pattern to an instance's centre, rounded to a whole pixel.
 * A fixed screen pattern would crawl across the building as the camera turns.
 * Two versions at t and -t fill each other's holes exactly. Both write depth. */
export function bindDissolve(shader: THREE.WebGLProgramParametersWithUniforms, instanceFade?: string) {
  shader.uniforms.dissolveRes = dissolveRes;
  shader.vertexShader = shader.vertexShader.replace('void main() {', `
    ${instanceFade ? '' : 'attribute vec4 fade;'}
    #ifndef WALL_SOLID
    uniform vec2 dissolveRes;
    varying float vFade;
    varying vec2 vDissolveAt;
    #endif
    void main() {
      #ifndef WALL_SOLID
      ${instanceFade ? 'vec4 fade = ' + instanceFade + ';' : ''}
      vFade = fade.x;
      vec4 centre = projectionMatrix * viewMatrix * vec4(fade.yzw, 1.0);
      vec2 pixel = (centre.xy / max(abs(centre.w), 1e-4) * 0.5 + 0.5) * dissolveRes;
      vDissolveAt = clamp(floor(pixel + 0.5), -8192.0, 8192.0);
      #endif`);
  shader.fragmentShader = shader.fragmentShader.replace('void main() {', `
    #ifndef WALL_SOLID
    varying float vFade;
    varying vec2 vDissolveAt;
    #endif
    void main() {
      #ifndef WALL_SOLID
      if (vFade < 1.0) {
        float dot_ = fract(52.9829189 * fract(dot(gl_FragCoord.xy - vDissolveAt, vec2(0.06711056, 0.00583715))));
        if (vFade >= 0.0 ? dot_ >= vFade : dot_ < -vFade) discard;
      }
      #endif`);
}
