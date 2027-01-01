import * as THREE from 'three';
import { SkyMaterial } from '@takram/three-atmosphere';

// The horizon and the upper sky have different optical paths. Apply the
// same spectral attenuation to the visible atmosphere and the probe map.
// Radiance, including the bright region around the sun, comes from the LUT.
export const SKY_TRANSMISSION = /* glsl */ `
  uniform vec3 lowExtinctionRGB, highExtinctionRGB;
  vec3 skyTransmission(float elevation) {
    float h = max(0., elevation);
    float low = 1. / (1. + 11. * h * h);
    return exp(-mix(highExtinctionRGB, lowExtinctionRGB, low));
  }
`;

// Sample the same atmospheric scattering tables as the view pass, without
// the solar disc. The disc is already accounted for by the direct light.
// Uniform azimuth and sin(elevation) give each texel equal solid angle.
export const SKY_WIDTH = 128, SKY_HEIGHT = 48;
const hemisphere = /* glsl */ `
  float phi = (vUv.x - 0.5) * 2.0 * PI;
  float h = vUv.y;
  float radius = sqrt(1.0 - h * h);
  vec3 rayDirection = normalize(mat3(worldToECEFMatrix) * vec3(radius * cos(phi), h, radius * sin(phi)));
`;

// The view and the diffuse probe must see identical radiance and filters.
export function skyView(low: THREE.Vector3, high: THREE.Vector3) {
  const material = new SkyMaterial({ sun: false, moon: false, ground: false, depthTest: false });
  material.uniforms.lowExtinctionRGB = new THREE.Uniform(low);
  material.uniforms.highExtinctionRGB = new THREE.Uniform(high);
  material.fragmentShader = material.fragmentShader
    .replace('uniform vec3 sunDirection;', SKY_TRANSMISSION + 'uniform mat4 worldToECEFMatrix;\nuniform vec3 sunDirection;')
    .replace('vec3 rayDirection = normalize(vRayDirection);', hemisphere)
    .replace('outputColor.a = 1.0;', 'outputColor.rgb *= skyTransmission(h);\n  outputColor.a = 1.0;');
  return material;
}

export interface SkySample {
  revision: number;
  table?: Pick<THREE.Data3DTexture, 'image' | 'type' | 'format'>;
  position: number[];
  worldToECEF: number[];
  sun: number[];
  low: number[];
  high: number[];
}

export type SkyResult = { revision: number; coefficients: Float32Array } | null;
