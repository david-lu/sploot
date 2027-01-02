import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute, EffectPass } from 'postprocessing';
import type { AerialPerspectiveEffect } from '../../soar/src/takram';
import { conventionalDepth } from '../../soar/src/takram';
import { SURFACE_DEPTH_GLSL } from '../../soar/src/cloudDepth';

// One texel is about a degree of view. The tables hold smooth functions of
// the ray alone, so no scene depth can bleed across a silhouette.
const WIDTH = 96, HEIGHT = 64;
export const AIR_TABLE = { width: WIDTH, height: HEIGHT };

/** Evaluates the precomputed atmosphere along a coarse grid of rays. Over
 * the few kilometres of the city, scattering is a parabola in distance and
 * the optical depth is nearly straight. Two lookups fit both. */
class Table extends Effect {
  constructor(private readonly source: AerialPerspectiveEffect) {
    const shader = source as unknown as { getFragmentShader(): string; getVertexShader(): string };
    const aerial = shader.getFragmentShader();
    // The disc is far smaller than a texel. AirTable draws it per pixel.
    super('AirTable', '#define SOAR_NO_DISC\n' + aerial.slice(0, aerial.indexOf('void mainImage(')) + /* glsl */ `
      vec3 airAt(vec3 ray, float metres, out vec3 tau) {
        vec3 through;
        vec3 light = GetSkyRadianceToPoint(vCameraPosition, vCameraPosition + ray * (metres * METER_TO_LENGTH_UNIT),
          0., sunDirection, through);
        tau = -log(clamp(through, 1e-4, 1.));
        return light;
      }
      void mainImage(const vec4 inputColor, const vec2 uv, out vec4 outputColor) {
        // The outer texel centres lie on the edges of the picture.
        vec2 grid = vec2(${WIDTH}., ${HEIGHT}.);
        // Four tables share one texture, side by side.
        vec2 tile = floor(uv * 2.);
        vec2 at = ((uv * 2. - tile) * grid - 0.5) / (grid - 1.);
        vec4 view = inverseProjectionMatrix * vec4(at * 2. - 1., 1., 1.);
        vec3 ray = normalize(mat3(worldToECEFMatrix) * (mat3(inverseViewMatrix) * view.xyz));
        vec3 halfTau, tau;
        vec3 middle = airAt(ray, 0.5 * soarFadeTo, halfTau), end = airAt(ray, soarFadeTo, tau);
        const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
        float bend = 2. - 4. * dot(halfTau, luma) / max(1e-6, dot(tau, luma));
        // Bound the disc as the full sky does, before the glare is added.
        vec3 through;
        GetSkyRadiance(vCameraPosition, ray, 0., sunDirection, through);
        vec3 sun = through * GetSolarRadiance();
        sun *= 24. / (24. + max(max(sun.r, sun.g), sun.b));
        outputColor = tile.y < 0.5
          ? (tile.x < 0.5 ? vec4(soarSky(ray, 0., 0.), sun.b / 24.) : vec4(tau, 0.5 + 0.25 * bend))
          : (tile.x < 0.5 ? vec4(4. * middle - end, sun.r / 24.) : vec4(2. * end - 4. * middle, sun.g / 24.));
      }`, {
      blendFunction: BlendFunction.SRC,
      vertexShader: shader.getVertexShader(),
      uniforms: source.uniforms as unknown as Map<string, THREE.Uniform>,
      defines: source.defines as Map<string, string>,
    });
    source.addEventListener('change', () => this.setChanged());
  }

  override update(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, dt?: number) {
    this.source.update(renderer, input, dt);
  }
}

/** The physical air over the scene and the open sky behind it, read from
 * the tables. The distance still comes from each physical pixel. */
export class AirTable extends Effect {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly pass: EffectPass;

  constructor(private readonly aerial: AerialPerspectiveEffect, private readonly camera: THREE.PerspectiveCamera, sunWorld: THREE.Uniform) {
    const target = new THREE.WebGLRenderTarget(2 * WIDTH, 2 * HEIGHT, { type: THREE.HalfFloatType, depthBuffer: false });
    const shared = aerial.uniforms as unknown as Map<string, THREE.Uniform>;
    super('AirTableLight', /* glsl */ `
      uniform sampler2D tAir;
      uniform mat4 airProjInv, airViewInv;
      uniform vec3 sunWorld;
      uniform vec2 paintSunShape;
      uniform float soarFadeFrom, soarFadeTo;
      ${SURFACE_DEPTH_GLSL}
      vec4 airTile(vec2 at, float x, float y) { return textureLod(tAir, 0.5 * (at + vec2(x, y)), 0.); }
      // An open pixel and a surface at the draw limit see the same sky.
      vec3 skyAt(vec2 at, vec3 ray, float span) {
        vec4 sky = airTile(at, 0., 0.);
        float r = length(ray - sunWorld);
        if (paintSunShape.x > 0. && ray.y > 0. && r < paintSunShape.x + span) {
          vec3 sun = 24. * vec3(airTile(at, 0., 1.).a, airTile(at, 1., 1.).a, sky.a);
          sky.rgb += sun * (1. - smoothstep(paintSunShape.x - span, paintSunShape.x + span, r));
        }
        return sky.rgb;
      }
      void mainImage(const in vec4 resolved, const in vec2 uv, const in float depth, out vec4 result) {
        result = resolved;
        vec4 view = airProjInv * vec4(uv * 2. - 1., depth * 2. - 1., 1.);
        vec2 grid = vec2(${WIDTH}., ${HEIGHT}.);
        vec2 at = (uv * (grid - 1.) + 0.5) / grid;
        vec4 through = airProjInv * vec4(uv * 2. - 1., 1., 1.);
        vec3 ray = mat3(airViewInv) * normalize(through.xyz);
        float span = max(0.00001, 0.52 * length(dFdx(ray) + dFdy(ray)));
        // ContactLight shares alpha between coverage and direct light.
        float coverage = min(1., 2. * resolved.a);
        if (coverage == 0.) {
          result = vec4(skyAt(at, ray, span) + resolved.rgb, 0.);
          return;
        }
        result.rgb /= coverage;
        if (coverage < 1.) {
          float d = surfaceDepth(uv, depth, coverage);
          // A subpixel bar can miss the depth sample in every neighbouring pixel.
          if (d >= 1.) return;
          view = airProjInv * vec4(uv * 2. - 1., d * 2. - 1., 1.);
        }
        float metres = length(view.xyz / view.w), x = min(1., metres / soarFadeTo);
        vec4 loss = airTile(at, 1., 0.);
        float bend = 4. * loss.a - 2.;
        result.rgb = result.rgb * exp(-loss.rgb * (x * (1. + bend * (x - 1.))))
          + max(vec3(0.), x * (airTile(at, 0., 1.).rgb + x * airTile(at, 1., 1.).rgb));
        // Keep the actual sky at the draw limit.
        if (metres > soarFadeFrom)
          result.rgb = mix(result.rgb, skyAt(at, ray, span), smoothstep(soarFadeFrom, soarFadeTo, metres));
      }`, {
      blendFunction: BlendFunction.SRC, attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['tAir', new THREE.Uniform(target.texture)],
        ['airProjInv', new THREE.Uniform(camera.projectionMatrixInverse)],
        ['airViewInv', new THREE.Uniform(camera.matrixWorld)],
        ['sunWorld', sunWorld],
        ...['paintSunShape', 'soarFadeFrom', 'soarFadeTo'].map(name => [name, shared.get(name)!] as const),
      ]),
    });
    this.target = target;
    this.pass = new EffectPass(camera, new Table(aerial));
  }

  override initialize(renderer: THREE.WebGLRenderer, alpha: boolean, type: number) {
    super.initialize(renderer, alpha, type as never);
    this.pass.initialize(renderer, alpha, type);
    conventionalDepth(this.pass);
    this.pass.setSize(2 * WIDTH, 2 * HEIGHT);
  }

  /** The moon and the stars' full sky stay with the general shader. */
  get usable() {
    const u = this.aerial.uniforms as unknown as Map<string, THREE.Uniform>;
    return !!this.aerial.scatteringTexture && u.get('singlePalette')!.value && u.get('paintDay')!.value === 1;
  }

  prepare(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, dt: number) {
    this.pass.mainCamera = this.camera;
    renderer.setRenderTarget(this.target);
    renderer.clear(true, false, false);
    this.pass.render(renderer, input, this.target, dt);
  }

  override dispose() {
    this.pass.dispose();
    this.target.dispose();
    super.dispose();
  }
}
