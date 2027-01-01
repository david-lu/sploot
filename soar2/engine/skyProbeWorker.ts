import * as THREE from 'three';
import { skyView, SKY_WIDTH as width, SKY_HEIGHT as height, type SkySample } from '../../soar/src/skyView';

// Even a signalled pixel-pack buffer can block behind later scene draws
// in Chrome. Keep projection and the final nine-pixel read on an independent
// context. The main renderer never waits for this queue to drain.
const canvas = new OffscreenCanvas(1, 1);
canvas.addEventListener('webglcontextlost', () => self.postMessage(null));
const renderer = new THREE.WebGLRenderer({ canvas });
if (!renderer.extensions.has('EXT_color_buffer_float')) throw Error('Float sky projection unavailable');
const camera = new THREE.PerspectiveCamera();
const low = new THREE.Vector3(), high = new THREE.Vector3();
const sky = skyView(low, high);
const view = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, depthBuffer: false });
const geometry = new THREE.PlaneGeometry(2, 2);
const quad = new THREE.Mesh(geometry, sky);
quad.frustumCulled = false;

// Tabulate Three's exact SH convention once. All pixels of this
// hemisphere have the same solid angle, including the polar row.
function projectionWeights() {
  const weights = new Float32Array(9 * width * height);
  const basis = new Array<number>(9), v = new THREE.Vector3();
  for (let y = 0; y < height; y++) {
    const h = (y + 0.5) / height, radius = Math.sqrt(1 - h * h);
    for (let x = 0; x < width; x++) {
      const phi = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
      v.set(radius * Math.cos(phi), h, radius * Math.sin(phi));
      THREE.SphericalHarmonics3.getBasisAt(v, basis);
      for (let j = 0; j < 9; j++) weights[(j * height + y) * width + x] = basis[j] * (2 * Math.PI / (width * height));
    }
  }
  const texture = new THREE.DataTexture(weights, width, 9 * height, THREE.RedFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

const options = { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
const rows = new THREE.WebGLRenderTarget(9, height, options);
const result = new THREE.WebGLRenderTarget(9, 1, options);
const coefficients = new Float32Array(9 * 4);

function reduction(input: THREE.Texture, body: string, weights?: THREE.Texture) {
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: { source: new THREE.Uniform(input), weights: new THREE.Uniform(weights) },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D source, weights;
      void main() {
        ivec2 outPixel = ivec2(gl_FragCoord.xy);
        vec3 sum = vec3(0.);
        ${body}
        gl_FragColor = vec4(sum, 1.);
      }
    `,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

// Integrate one ring per coefficient in parallel, then sum the rings.
const rings = reduction(view.texture, /* glsl */ `
  for (int x = 0; x < ${width}; ++x) {
    float w = texelFetch(weights, ivec2(x, outPixel.x * ${height} + outPixel.y), 0).r;
    sum += w * texelFetch(source, ivec2(x, outPixel.y), 0).rgb;
  }
`, projectionWeights());
const finish = reduction(rows.texture, /* glsl */ `
  for (int y = 0; y < ${height}; ++y) sum += texelFetch(source, ivec2(outPixel.x, y), 0).rgb;
`);

self.onmessage = ({ data }: MessageEvent<SkySample>) => {
  if (data.table) {
    // With no solar disc, ground or shadow length, only the combined
    // scattering table contributes to the hemisphere. Reuse the decoded
    // values, then release this context's CPU copy after upload.
    const { image, type, format } = data.table;
    if (type === THREE.FloatType && !renderer.extensions.has('OES_texture_float_linear')) {
      self.postMessage(null);
      return;
    }
    const texture = new THREE.Data3DTexture(image.data, image.width, image.height, image.depth);
    texture.format = format;
    texture.type = type;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.onUpdate = () => { texture.image.data = null; };
    texture.needsUpdate = true;
    sky.scatteringTexture = texture;
  }
  camera.position.fromArray(data.position);
  sky.worldToECEFMatrix.fromArray(data.worldToECEF);
  sky.sunDirection.fromArray(data.sun);
  low.fromArray(data.low);
  high.fromArray(data.high);
  renderer.setRenderTarget(view);
  renderer.render(quad, camera);
  renderer.setRenderTarget(rows);
  renderer.render(rings, camera);
  renderer.setRenderTarget(result);
  renderer.render(finish, camera);
  renderer.readRenderTargetPixels(result, 0, 0, 9, 1, coefficients);
  const gl = renderer.getContext();
  self.postMessage(gl.getError() === gl.NO_ERROR ? { revision: data.revision, coefficients } : null);
};
