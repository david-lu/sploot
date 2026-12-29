import * as THREE from 'three';
import type { CloudsEffect } from '../../soar/src/cloudvol';
import { pigment } from './pigment';

// Keep the simulation's ribbon geometry, subpixel coverage and depth
// test. Its two random shape parameters stay with the head as it moves.
export function paintWind(object: THREE.Object3D, clouds: CloudsEffect) {
  if (!(object instanceof THREE.Mesh) || object.name !== 'Wind streaks') return;
  const material = object.material;
  if (!(material instanceof THREE.ShaderMaterial) || material.uniforms.tWindPaint) return;
  Object.assign(material.uniforms, {
    tWindPaint: { value: pigment() },
    windBrush: clouds.uniforms.get('skyBrushwork'),
    windSun: clouds.uniforms.get('hazeBeam'),
    windSky: clouds.uniforms.get('hazeFill'),
  });
  material.vertexShader = 'varying vec3 vStroke;\n' + material.vertexShader
    .replace('void main() {', 'void main() { vStroke = vec3(position.y, aShape);');
  material.fragmentShader = material.fragmentShader.replace('void main()', 'void ribbon()') + /* glsl */ `
    varying vec3 vStroke;
    uniform float windBrush;
    uniform vec3 windSun, windSky;
    uniform sampler2D tWindPaint;
    void main() {
      float t = vStroke.x;
      float side = vBand.x / max(vBand.y, 1.e-6);
      float span = vBand.y / max(fwidth(vBand.x), 1.e-6);
      vec2 uv = vStroke.yz * 4.7 + vec2(0.32 * t, 0.027 * side);
      vec3 ink = texture2D(tWindPaint, uv).rgb - 0.502;
      ribbon();
      // Ease the square head to a point. Only resolve the dry sides of
      // a stroke when the ribbon is wide enough to cover several pixels.
      float head = 1. - smoothstep(0.67 + 0.24 * ink.b, 1., t);
      float edge = smoothstep(0.25, 1., abs(side + 0.32 * ink.g));
      float load = (0.64 + 0.58 * ink.r) * head * (1. - edge * smoothstep(0.64, 2.4, span));
      vec3 light = max(vec3(0.), windSun + windSky);
      vec3 tint = light / max(0.001, max(light.r, max(light.g, light.b)));
      gl_FragColor.rgb *= mix(vec3(1.), load * mix(vec3(1.), tint, 0.61), min(1., 1.5 * windBrush));
    }
  `;
  material.needsUpdate = true;
}
