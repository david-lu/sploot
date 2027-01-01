import { SKY_TRANSMISSION } from './skyView';
import type { Quality } from './quality';
import { resolveFrameSettings, type FrameSettings } from './frameSettings';
import * as THREE from 'three';
import { solveAgx } from './agx';
import { ActorShadows, CHARCOAL_STENCIL, FIGURE_STENCIL, PLAYER_LAYER, PLAYER_STENCIL } from './actorShadows';
import { CityShadow } from './cityShadow';
import { CITY_CASCADE_GLSL } from './pcf';
import { SURFACE_DEPTH_GLSL, SURFACE_NORMAL_GLSL } from './cloudDepth';
import { BlendFunction, BloomEffect, Effect, EffectAttribute, EffectComposer, EffectPass, Pass, RenderPass, SMAAEffect } from 'postprocessing';
import { AerialPerspectiveEffect, PrecomputedTexturesLoader, SkyLightProbe, SunDirectionalLight } from '@takram/three-atmosphere';
import { Ellipsoid, EXRTextureLoader } from '@takram/three-geospatial';
import type { Cloud } from './world';
import type { CloudBake } from './cloudBake';
import type { SchoolLight } from './fishLight';
import type { Look } from './looks';
import { CloudField, CloudShadowEffect, CloudsEffect } from './cloudvol';
import { onOptimization, optimized } from './optimizations';
import { cloudHazeDensity, type CloudHaze } from './cloudHaze';
import { HazeBlur, type HazeProfile, type ViewHaze } from './haze';
import { FADE_FROM, FADE_TO, PAINTED_SKY_GLSL, PaintedSky, paintedCards } from './paintsky';
import { bindShadowSky, BUILDING_LIGHT_DEFAULTS, LIGHT_AND_SHADE, SHADOW_UNIFORMS } from './shadowColour';
import { shapeSkyFill } from './skyFill';

// The camera can approach a wall within centimetres while another facade is kilometres away.
// A floating-point reversed depth buffer keeps that precision while letting the GPU
// reject hidden walls before running their fragment shaders. Keep logarithmic depth
// where either zero-to-one clipping or the multisampled depth/stencil format is absent.
export function createRenderer(canvas = document.createElement('canvas')) {
  // The world and cloud targets have their own MSAA. Only the final
  // full-screen triangle reaches the canvas, with no edges to resolve.
  const context = canvas.getContext('webgl2', { antialias: false, alpha: true, powerPreference: 'high-performance' });
  if (!context) throw new Error('WebGL 2 is required');
  const reverse = !!context.getExtension('EXT_clip_control') &&
    context.getInternalformatParameter(context.RENDERBUFFER, context.DEPTH32F_STENCIL8, context.SAMPLES).includes(4);
  const renderer = new THREE.WebGLRenderer({
    canvas, context, reversedDepthBuffer: reverse, logarithmicDepthBuffer: !reverse,
  });
  // Cloud geometry, the skyline and the actor atlas have their own depth buffers.
  renderer.state.buffers.depth.setReversed(false);
  return renderer;
}

// Keep the simulation, culling and atmospheric reconstruction on their original projection.
class WorldCamera extends THREE.PerspectiveCamera {
  override get reversedDepth() { return true; }
}

// The sun's shadows fade out toward the edge of its shadow map, in every lit material: without this a building's
// shadow appears all at once as the map's edge steps over it. By how far the surface is from the *camera* across
// the map, not from the map's middle: the map follows the camera in steps (a sixteenth of its width at a time, so
// it needn't be made again every frame), and measured from its middle the fade jumped with every step. A shadow
// part-faded, a few hundred metres off, got a good deal darker or lighter all at once as she walked over a step's
// line: the shadows popping. The camera's place in each map is worked out with the vertices (it's the same for
// all of them) and handed on.
{
  const call = 'getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] )';
  const sample = `directLight.color *= ( directLight.visible && receiveShadow ) ? ${call} : 1.0;`;
  const light = 'getDirectionalLightInfo( directionalLight, directLight );';
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  if (chunk.includes(sample) && chunk.includes(light)) {
    // Both cascades represent one sun. On receivers that also sample the
    // actor atlas, collect coverage first and attenuate the beam only once.
    THREE.ShaderChunk.lights_fragment_begin = chunk
      .replace('DirectionalLight directionalLight;', `
        DirectionalLight directionalLight;
        float soarCast = 0.0, soarBoundary = 0.0, soarVisibility, soarReach, soarCascade = 1.0;
        float soarFar = cityWideShare(length(geometryPosition));
        #ifdef SOAR_CAST_RECEIVER
          float soarFacing = dot(geometryNormal, directionalLights[0].direction);
          #ifdef SOAR_FIBRES
            // Light can reach both sides. Keep the shadow lookup on the
            // reverse face too. The BRDF still uses the actual normal.
            soarFacing = 1.0;
          #endif
        #endif`)
      .replace(light, `${light}
        #if NUM_DIR_LIGHTS > 1
          soarCascade = UNROLLED_LOOP_INDEX == 0 ? soarFar : (UNROLLED_LOOP_INDEX == 1 ? 1.0 - soarFar : 1.0);
          directLight.color *= soarCascade;
        #endif`)
      .replace(sample, `
        #ifdef SOAR_CAST_RECEIVER
          directionalLightShadow.shadowIntensity = 1.0;
          // Both maps cover one sun. A face in its own shade takes no cast shadow.
          if (soarFacing <= 0.0) soarCascade = 0.0;
        #endif
        #if defined(CONCRETE_RELIEF) && UNROLLED_LOOP_INDEX == 0
          // Reuse the skyline lookup throughout the material dissolve.
          // Only the near cascade contributes to the concrete edge brush.
          if (towerCover >= 0.) {
            soarCast += soarCascade * towerCover;
          } else
        #endif
        {
          soarReach = soarShadowEdge(vDirectionalShadowCoord[ i ], vSoarShadowEye[ i ], UNROLLED_LOOP_INDEX == 1 ? vec2(0.82, 0.95) : vec2(0.55, 0.86));
          #if defined(CONCRETE_RELIEF) && defined(SHADOWMAP_TYPE_PCF) && UNROLLED_LOOP_INDEX == 1
            // The close roof filter accounts for the slope in light space
            // in the first lookup. It doesn't need a second pass on edges.
            if (planeNormal.y > 0.995) {
              soarVisibility = (directLight.visible && receiveShadow && soarCascade > 0.0 && soarReach > 0.0)
                ? roofTent(directionalShadowMap[ i ], directionalLightShadow.shadowMapSize,
                    vDirectionalShadowCoord[ i ], directionalLightShadow.shadowBias, vSoarLevel) : 1.0;
            } else
          #endif
          {
            soarVisibility = (directLight.visible && receiveShadow && soarCascade > 0.0 && soarReach > 0.0) ? ${call} : 1.0;
            #if defined(SOAR_CAST_RECEIVER) && defined(SHADOWMAP_TYPE_PCF) && UNROLLED_LOOP_INDEX == 1
              // Resolve stair steps only in the close map. A wider filter
              // on the city-wide map can reach metres beyond an opening.
              if (soarVisibility > 0.0 && soarVisibility < 1.0) {
                soarVisibility = soarSmoothEdge(directionalShadowMap[ i ], directionalLightShadow.shadowMapSize,
                  vDirectionalShadowCoord[ i ], directionalLightShadow.shadowBias, soarVisibility, vSoarLevel);
              }
            #endif
          }
          #ifdef SOAR_CAST_RECEIVER
            #if defined(CITY_SHELTER) && UNROLLED_LOOP_INDEX == 0
              // Replace only the missing fraction of the wide map. This
              // is coverage, not a new edge for the shadow brush.
              if (receiveShadow && soarReach < 1.0 && soarCascade > 0.0) {
                soarCast += soarCascade * (1.0 - soarReach) *
                  distantShelter(directLight.direction, geometryPosition, geometryNormal);
              }
            #endif
            // Count only partially covered filter footprints. The map's
            // distance fade and cascade blend aren't shadow boundaries.
            soarCast += (1.0 - soarVisibility) * soarCascade * soarReach;
            soarBoundary += soarVisibility * (1.0 - soarVisibility) * soarCascade * soarReach;
          #else
            directLight.color *= mix(1.0, soarVisibility, soarReach);
          #endif
        }`);
    // Three rotates the directional shadow taps by a per-screen-pixel hash. Without temporal
    // accumulation that grain crawls over the walls. Keep the five taps fixed in the shadow map.
    THREE.ShaderChunk.shadowmap_pars_fragment = THREE.ShaderChunk.shadowmap_pars_fragment.replace(
      'float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;', 'float phi = 0.0;'
    );
    THREE.ShaderChunk.shadowmap_pars_fragment += `
      ${CITY_CASCADE_GLSL}
      #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
        varying vec3 vSoarShadowEye[ NUM_DIR_LIGHT_SHADOWS ];
        #if NUM_DIR_LIGHT_SHADOWS > 1
          varying vec2 vSoarLevel;
        #endif
        #if defined(SOAR_CAST_RECEIVER) && defined(SHADOWMAP_TYPE_PCF) && NUM_DIR_LIGHT_SHADOWS > 1
          // A separable 1,2,3,2,1 tent with bilinear pairs. A narrower
          // ramp restores edge contrast after averaging across the grid.
          // Under a low sun a floor comes a foot nearer the light with
          // each texel, so a tap beside the lookup finds the floor in
          // front of the surface being shaded. Let each tap pass anything
          // a level surface through the lookup would cover.
          float soarSmoothEdge(highp sampler2DShadow map, vec2 size, vec4 coord, float bias, float lit, vec2 level) {
            vec3 sc = coord.xyz / coord.w;
            #ifdef USE_REVERSED_DEPTH_BUFFER
              sc.z -= bias;
            #else
              sc.z += bias;
            #endif
            vec2 texel = sc.xy * size, f = fract(texel - 0.5);
            vec3 wx = vec3(3.0 - 2.0 * f.x, 5.0, 1.0 + 2.0 * f.x);
            vec3 wy = vec3(3.0 - 2.0 * f.y, 5.0, 1.0 + 2.0 * f.y);
            vec3 offsets = vec3(-2.0, 0.0, 2.0);
            vec3 u = (texel.x - f.x + offsets + vec3(2.0 - f.x, 2.0 + f.x, f.x) / wx) / size.x;
            vec3 v = (texel.y - f.y + offsets + vec3(2.0 - f.y, 2.0 + f.y, f.y) / wy) / size.y;
            float sum = 0.0;
            for (int y = 0; y < 3; ++y) for (int x = 0; x < 3; ++x) {
              float room = min(abs(dot(level, vec2(u[x], v[y]) - sc.xy)), 0.0002);
              #ifdef USE_REVERSED_DEPTH_BUFFER
                room = -room;
              #endif
              sum += wx[x] * wy[y] * texture(map, vec3(u[x], v[y], sc.z - room));
            }
            return mix(lit, smoothstep(0.115, 0.885, sum / 81.0), smoothstep(0.0, 0.10, min(lit, 1.0 - lit)));
          }
        #endif
        // followShadows keeps this entire fade inside the wide map.
        // The near cascade is already gone at 116 m, before its own fade begins.
        float soarShadowEdge(vec4 c, vec3 eye, vec2 fade) {
          vec3 offset = (c.xyz / c.w - eye) * 2.0;
          float reach = 1.0 - smoothstep(fade.x, fade.y, length(offset.xy));
          #ifdef CITY_SHELTER
            // A tower along the light ray can leave the depth range
            // while still projecting near the middle of the map.
            reach *= 1.0 - smoothstep(0.8, 0.92, abs(offset.z));
          #endif
          return reach;
        }
      #endif`;
    THREE.ShaderChunk.shadowmap_pars_vertex += `
      #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
        varying vec3 vSoarShadowEye[ NUM_DIR_LIGHT_SHADOWS ];
        #if NUM_DIR_LIGHT_SHADOWS > 1
          varying vec2 vSoarLevel;
        #endif
      #endif`;
    THREE.ShaderChunk.shadowmap_vertex += `
      #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
        #pragma unroll_loop_start
        for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
          vSoarShadowEye[ i ] = ( directionalShadowMatrix[ i ] * vec4( cameraPosition, 1.0 ) ).xyz;
        }
        #pragma unroll_loop_end
        #if NUM_DIR_LIGHT_SHADOWS > 1
          // How fast a level surface's depth changes across the close map.
          {
            mat4 m = directionalShadowMatrix[ 1 ];
            vec2 a = vec2(m[0][0], m[2][0]), b = vec2(m[0][1], m[2][1]), d = vec2(m[0][2], m[2][2]);
            float det = a.x * b.y - a.y * b.x;
            // With the sun on the horizon the slope has no bound.
            vSoarLevel = abs(det) < 1e-12 ? vec2(0.0) : vec2(d.x * b.y - d.y * b.x, d.y * a.x - d.x * a.y) / det;
          }
        #endif
      #endif`;
  }
}

/**
 * The picture: takram's three-geospatial (Takram Design Engineering, MIT) for the sky and the air: Eric Bruneton's
 * precomputed atmospheric scattering for the sky, the sun's and the sky's light and the aerial perspective
 * (@takram/three-atmosphere), through pmndrs' postprocessing; and soar's own volumetric clouds (cloudvol.ts) in it,
 * lit by the same sun and sky.
 *
 * Lit as takram's "light-source lighting": the world keeps three's own materials and shadow maps, lit by a
 * SunDirectionalLight (the sun through the air to the camera) and a SkyLightProbe (the sky's irradiance as
 * harmonics), both worked out on the CPU from the precomputed tables and copied onto soar's own lights; the aerial
 * perspective then puts the air between the camera and everything and the sky behind it all, and the clouds and
 * the haze are laid over that.
 *
 * takram's frame is the earth's (ECEF, metres): soar's world is set down on the equator at 0° longitude, ALTITUDE
 * metres up, x north, y up, z east.
 */

/** How high (m) above the ellipsoid soar's y = 0 is (the sea of cloud, at y -90, is then a little above the ground). */
export const ALTITUDE = 200;
export type { AerialPerspectiveEffect } from '@takram/three-atmosphere';
const PLAYER_REACH = 4, PLAYER_NEAR = 37, PLAYER_FAR = 190;
const MIN_SHADOW_SLOPE = Math.tan(THREE.MathUtils.degToRad(16));
const HORIZON_SLOPE = Math.tan(THREE.MathUtils.degToRad(0.5));

export interface ExposureSettings { auto: boolean; compensation: number; manual: number; speed: number }

/** The layer of what's drawn after the clouds, among them (the updrafts' wisps): not the main camera's. */
export const SEE_THROUGH_LAYER = 8;

/** Transparent pencil ribbons share the building lighting and precede haze. */
export const EDGE_LAYER = 9;

/** The composer already copied world depth for the pencil's centre-line test
 * and later effects. In the live MSAA buffer keep only the depth of actors,
 * plants and rebar. This lets a stroke span its own walls while nearer
 * objects clip it sample by sample. Draw before the transparent ribbons. */
function pencilDepthMask() {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    colorWrite: false, depthFunc: THREE.AlwaysDepth,
    stencilWrite: true, stencilFunc: THREE.EqualStencilFunc, stencilRef: 0,
    vertexShader: `
      void main() {
        #ifdef USE_REVERSED_DEPTH_BUFFER
          gl_Position = vec4(position.xy, 0.0, 1.0);
        #else
          gl_Position = vec4(position.xy, 1.0, 1.0);
        #endif
      }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
  }));
  mesh.renderOrder = -1; // Clear non-actor depth before the opaque pencil depth draws.
  mesh.layers.set(EDGE_LAYER);
  mesh.frustumCulled = false;
  return mesh;
}

// A free bit beside the actor masks in actorShadows.ts. An actor drawn on
// top replaces it. Cleared before the depth and stencil are copied.
const CLOUD_STENCIL = 16;

/** Opaque cloud drawn ahead of the world leaves its own depth in front of
 * the walls it blanked. Put open sky back there, or the composite, strokes
 * and contact light would read a surface in the bank. The occluder tags its
 * samples. Here it draws again a little nearer and drops the tag where a
 * closer wall covers it. A wall that near the back of the bank is hidden. */
function restoreSkyDepth(occluder: THREE.Mesh<THREE.BufferGeometry, THREE.Material>) {
  const clear = pencilDepthMask();
  clear.layers.set(0);
  const group = new THREE.Group();
  for (const [order, mesh] of [occluder, clear].entries()) {
    // Follow the transparent draws too. They still test the cloud.
    mesh.renderOrder = 1e9 + order;
    Object.assign(mesh.material, {
      transparent: true, blending: THREE.NoBlending, colorWrite: false, stencilWrite: true, stencilFunc: THREE.EqualStencilFunc,
      stencilRef: CLOUD_STENCIL, stencilFuncMask: CLOUD_STENCIL, stencilWriteMask: CLOUD_STENCIL,
    });
    group.add(mesh);
  }
  occluder.material.stencilZFail = THREE.ZeroStencilOp;
  clear.material.stencilZPass = THREE.ZeroStencilOp;
  return group;
}

/** The composer copies depth and stencil immediately after the world.
 * Later draws into the same multisampled target only need colour resolved. */
class WorldPass extends RenderPass {
  override render(...args: Parameters<RenderPass['render']>) {
    const input = args[1];
    if (input) input.resolveDepthBuffer = true;
    super.render(...args);
    if (input) input.resolveDepthBuffer = false;
  }
}

/** Draw a layer using the world's resolved depth and the current cloud distances. */
class LayerPass extends Pass {
  inputOverride?: THREE.WebGLRenderTarget;
  readonly uniforms = {
    tSceneDepth: { value: null as THREE.Texture | null }, tCloudDist: { value: null as THREE.Texture | null },
    tCloudNear: { value: null as THREE.Texture | null },
    uRes: { value: new THREE.Vector2(1, 1) }, uProjInv: { value: new THREE.Matrix4() },
  };
  constructor(private world: THREE.Scene, private cam: THREE.PerspectiveCamera, private layer: number, clouds: CloudsEffect) {
    super(layer === EDGE_LAYER ? 'BuildingEdgePass' : 'SeeThroughPass');
    this.uniforms.tCloudDist = clouds.uniforms.get('tCloudDist')!;
    this.uniforms.tCloudNear = clouds.uniforms.get('tCloudNear')!;
    this.needsSwap = false;
    this.needsDepthTexture = true;
  }
  override setDepthTexture(t: THREE.Texture) { this.uniforms.tSceneDepth.value = t; }
  override render(r: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget) {
    input = this.inputOverride ?? input;
    const u = this.uniforms;
    u.uRes.value.set(input.width, input.height);
    u.uProjInv.value.copy(this.cam.projectionMatrixInverse);
    const mask = this.cam.layers.mask, bg = this.world.background, auto = r.autoClear, shadows = r.shadowMap.needsUpdate;
    this.cam.layers.set(this.layer);
    this.world.background = null;
    r.autoClear = false;
    r.shadowMap.needsUpdate = false;
    r.setRenderTarget(this.renderToScreen ? null : input);
    r.render(this.world, this.cam);
    r.autoClear = auto;
    r.shadowMap.needsUpdate = shadows;
    this.world.background = bg;
    this.cam.layers.mask = mask;
  }
}

/** After lighting, alternate with a colour-only target instead of
 * resolving the world's multisample buffer again on each fullscreen pass. */
class ColourPass extends EffectPass {
  inputOverride?: THREE.WebGLRenderTarget;
  outputOverride?: THREE.WebGLRenderTarget;

  override render(r: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget, dt?: number) {
    super.render(r, this.inputOverride ?? input, this.outputOverride ?? output, dt);
  }
}

/** Painting back into the world's buffer would pay for a full 4× MSAA resolve again. */
class PaintPass extends EffectPass {
  readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });

  override setSize(width: number, height: number) {
    super.setSize(width, height);
    this.target.setSize(width, height);
  }

  override render(r: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, _output: THREE.WebGLRenderTarget, dt?: number) {
    super.render(r, input, this.target, dt);
  }
}

/** Feed SMAA the painted image when available, otherwise the composer's tone-mapped image. */
class FinalPass extends EffectPass {
  readonly #paint: PaintPass;

  constructor(camera: THREE.PerspectiveCamera, smaa: SMAAEffect, paint: PaintPass) {
    super(camera, smaa);
    this.#paint = paint;
  }

  override render(r: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget, dt?: number) {
    super.render(r, this.#paint.enabled ? this.#paint.target : input, output, dt);
  }
}

/** Scene lighting, palette solving and exposure are independent of the drawing API.
 * WebGL effects also own the live values edited by the style panel. The native
 * renderer reads those values without creating a WebGL context or a composer. */
export class Lighting {
  /** Renderers using the atmosphere's incident light skip the painted shadow model. */
  get naturalLight(): boolean { return false; }
  /** Called during construction, before any renderer-specific state exists. */
  protected cloudShape(): THREE.Data3DTexture | undefined { return undefined; }
  /** soar's clouds (cloudvol.ts), and their shadows on the world. */
  readonly clouds: CloudsEffect;
  readonly cloudShadows: CloudShadowEffect;
  readonly shadowDir = new THREE.Vector3();
  readonly aerial: AerialPerspectiveEffect;
  readonly bloom: BloomEffect;
  /** Ambient occlusion (see OcclusionEffect). */
  readonly ao: OcclusionEffect;
  /** The tone curve: AgX, with its look (see AgxEffect). */
  readonly tone: AgxEffect;
  /**
   * How much stronger the sky's light is than takram's (Bruneton's sky irradiance alone: about a twentieth of the
   * sun's at midday, so shadows go near black and muddy; the eye, and painters, read sunlit shade as open and
   * blue). An artistic fill, kept the sky's colour.
   */
  skyLightScale = 3.2;
  protected sunIntensity = LIGHT_AND_SHADE.sunIntensity;
  private cloudShadeMix = LIGHT_AND_SHADE.cloudShadeMix;
  private readonly hazeLiftLimit = new THREE.Uniform(LIGHT_AND_SHADE.hazeLiftLimit);
  protected readonly lowExtinction = new THREE.Vector3();
  protected readonly highExtinction = new THREE.Vector3();
  private readonly sunlight = new THREE.Vector3();
  private readonly bounce = new THREE.Vector3();
  private sunlightMix = 0;
  private bounceMix = 0;
  /** Diffuse light in the shade and the breadth of the clouds’ transition into sun (0–1). */
  lightSoftness = 0;
  /** Blend the directional sky and cloud-deck bounce toward uniform roof light. */
  shadowEven = 1;
  readonly skyShadows = SHADOW_UNIFORMS.skyShadows;
  readonly skyShadowDarkenFactor = SHADOW_UNIFORMS.skyShadowDarkenFactor;
  readonly lightSkyBlend = SHADOW_UNIFORMS.lightSkyBlend;
  readonly shadowByHeight = SHADOW_UNIFORMS.shadowByHeight;
  /** World (soar's) to earth-centred, earth-fixed coordinates. */
  readonly worldToECEF = new THREE.Matrix4();
  private readonly ecefRotation = new THREE.Matrix3();
  /** The sun's direction in the earth's frame. */
  private readonly sunECEF = new THREE.Vector3();
  /** takram's lights, used only for the sums (their colour and harmonics are copied onto soar's own). */
  private readonly sunCalc = new SunDirectionalLight();
  private readonly skyCalc = new SkyLightProbe();
  private ready = false;
  readonly atmosphere: Promise<void>;

  exposure = 10;
  exposureSettings: ExposureSettings = { auto: true, compensation: 0, manual: 10, speed: 1.5 };
  /** The light on level ground where the camera is (relative luminance): what the exposure is metered on. */
  groundIrradiance = 1;

  /**
   * The sun's shadow map is made again each frame, unless `shadowsKept`: then only on a frame `shadowsStale` has
   * been set for (main.ts sets it when the shadow box moves, the sun does, or a building near enough changes).
   */
  shadowsKept = false;
  shadowsStale = true;

  /** The Ghibli look's painted sky (paintsky.ts). */
  readonly painted: PaintedSky;

  constructor(readonly camera: THREE.PerspectiveCamera, readonly sunDir: THREE.Vector3,
              base: string, clouds: readonly Cloud[] | CloudBake, private readonly gl?: THREE.WebGLRenderer,
              city?: CityShadow) {
    // The world on the equator at 0° longitude, ALTITUDE up: x north, y up, z east.
    const origin = new THREE.Vector3(Ellipsoid.WGS84.radii.x + ALTITUDE, 0, 0);
    Ellipsoid.WGS84.getNorthUpEastFrame(origin, this.worldToECEF);
    this.ecefRotation.setFromMatrix4(this.worldToECEF);

    this.aerial = new AerialPerspectiveEffect(camera, { sky: true, sun: true, moon: true, correctGeometricError: false });
    paintTheSky(this.aerial);
    this.atmosphere = new Promise<void>((resolve, reject) => {
      // The WebGPU sky is painted. Its sun and sky probes only sample
      // these two 2D tables. WebGL's aerial pass also needs the 3D volumes.
      if (!gl) {
        const loader = new EXRTextureLoader();
        let remaining = 2;
        const ready = (texture: THREE.DataTexture) => {
          texture.type = THREE.HalfFloatType;
          texture.minFilter = texture.magFilter = THREE.LinearFilter;
          if (--remaining === 0) {
            this.ready = true;
            resolve();
          }
        };
        this.sunCalc.transmittanceTexture = loader.load(`${base}takram/transmittance.exr`, ready, undefined, reject);
        this.skyCalc.irradianceTexture = loader.load(`${base}takram/irradiance.exr`, ready, undefined, reject);
        return;
      }
      const loader = new PrecomputedTexturesLoader({ format: 'exr' });
      loader.setType(gl);
      const textures = loader.load(`${base}takram`, () => { this.ready = true; resolve(); }, undefined, reject);
      for (const e of [this.aerial, this.sunCalc, this.skyCalc]) Object.assign(e, textures);
      this.sunCalc.transmittanceTexture = textures.transmittanceTexture;
      this.skyCalc.irradianceTexture = textures.irradianceTexture;
    });
    for (const e of [this.aerial, this.sunCalc, this.skyCalc]) e.worldToECEFMatrix.copy(this.worldToECEF);

    const field = new CloudField(clouds, this.cloudShape());
    this.clouds = new CloudsEffect(camera, field, sunDir, city?.uniforms);
    this.painted = new PaintedSky(this.clouds.haze.uniforms.singlePalette);
    bindShadowSky(this.painted, sunDir, this.naturalLight);
    this.cloudShadows = new CloudShadowEffect(camera, field, this.shadowDir);

    this.ao = new OcclusionEffect(camera);
    this.bloom = new BloomEffect({ intensity: 0.05, luminanceThreshold: 6, luminanceSmoothing: 2, mipmapBlur: true, radius: 0.35 });
    this.tone = new AgxEffect();
    // (The painted sky's uniforms on both that draw it, before their passes are made.)
    const aerialUniforms = this.aerial.uniforms as unknown as Map<string, THREE.Uniform>;
    this.painted.share(aerialUniforms);
    this.painted.share(this.clouds.uniforms);
    // The cloud composite has the separate cloud and surface depths. Light
    // both columns there, sharing the shadow maps refreshed by the world pass.
    for (const name of ['tCityWide', 'cityWideOn', 'cityWideMatrix', 'cityWideBias', 'csSun', 'cloudShade'])
      this.clouds.uniforms.set(name, this.cloudShadows.u(name));
    this.clouds.uniforms.set('hazeLiftLimit', this.hazeLiftLimit);
    aerialUniforms.set('soarFadeFrom', SHADOW_UNIFORMS.soarFadeFrom);
    aerialUniforms.set('soarFadeTo', new THREE.Uniform(6000));
    aerialUniforms.set('skyScatter', new THREE.Uniform(new THREE.Vector3()));
    this.clouds.uniforms.set('skyScatter', aerialUniforms.get('skyScatter')!);
    aerialUniforms.set('atmosphereTint', new THREE.Uniform(new THREE.Vector3(1, 1, 1)));
    this.clouds.uniforms.set('atmosphereTint', aerialUniforms.get('atmosphereTint')!);
    aerialUniforms.set('lowExtinctionRGB', new THREE.Uniform(this.lowExtinction));
    aerialUniforms.set('highExtinctionRGB', new THREE.Uniform(this.highExtinction));
  }

  setCloudHaze(look: CloudHaze, away = look) {
    const u = this.clouds.uniforms;
    const write = (layer: CloudHaze, prefix: string) => {
      const near = layer.cloudHazeOn ? cloudHazeDensity(layer.cloudHazeNearStrength) : 0;
      const far = layer.cloudHazeOn ? cloudHazeDensity(layer.cloudHazeFarStrength) : 0;
      u.get(prefix + 'Layer')!.value.set(near, far, layer.cloudHazeHeight, layer.cloudHazeFalloff);
      u.get(prefix + 'Range')!.value.set(layer.cloudHazeNear, layer.cloudHazeFar);
      const tint = solveAgx(new THREE.Color(layer.cloudHazeTint), 1, this.tone.power, this.tone.sat, new THREE.Color());
      u.get(prefix + 'Tint')!.value.set(tint.r, tint.g, tint.b, layer.cloudHazeTintAmount);
    };
    write(look, 'cloudHaze');
    write(away, 'awayHaze');
  }

  private hazeKey = '';
  setHazeProfile(profile: HazeProfile | null, away?: Pick<ViewHaze, 'hazeProfile' | 'haze'>) {
    const key = JSON.stringify([profile, away?.hazeProfile, away?.haze, this.tone.power, this.tone.sat]);
    if (key === this.hazeKey) return;
    this.hazeKey = key;
    // Bake tints at unit exposure. The shader follows the light without rebaking the curve.
    this.clouds.haze.set(profile, c => solveAgx(c, 1, this.tone.power, this.tone.sat, new THREE.Color()), away);
  }

  setLightAndShade(look: typeof LIGHT_AND_SHADE & Partial<typeof BUILDING_LIGHT_DEFAULTS & Pick<Look, 'wetness' | 'specularity'>>) {
    this.sunIntensity = look.sunIntensity;
    if (this.naturalLight) SHADOW_UNIFORMS.localBounceGain.value.setScalar(1);
    this.cloudShadeMix = look.cloudShadeMix;
    this.cloudShadows.u('cloudShade').value = look.cloudShadowStrength;
    this.clouds.uniforms.get('skyHazeMix')!.value = look.skyHazeMix;
    this.clouds.uniforms.get('hazeHighlightFade')!.value = look.hazeHighlightFade;
    this.hazeLiftLimit.value = look.hazeLiftLimit;
    SHADOW_UNIFORMS.shadowBrushAmount.value = look.shadowBrush ? look.shadowBrushAmount : 0;
    SHADOW_UNIFORMS.surfaceWetness.value = look.wetness ?? 0;
    SHADOW_UNIFORMS.surfaceSpecularity.value = look.specularity ?? 1;
    for (const key of ['shadowBrushSize', 'shadowBrushSoft', 'shadowBrushVariation', 'buildingSpecular', 'buildingBounce', 'distantSunlight', 'localShadowDepth', 'localShadowStart', 'lightSkyFade', 'skyShadowContrast', 'skyShadowFill'] as const) {
      SHADOW_UNIFORMS[key].value = look[key];
    }
    for (const key of Object.keys(BUILDING_LIGHT_DEFAULTS) as (keyof typeof BUILDING_LIGHT_DEFAULTS)[]) {
      if (this.painted.singlePalette.value && (key === 'directionalBuildings' || key.startsWith('buildingAway'))) continue;
      if (key === 'buildingAwayLit' || key === 'buildingAwayShade') {
        unitColour(look[key] ?? BUILDING_LIGHT_DEFAULTS[key], SHADOW_UNIFORMS[key].value);
      } else SHADOW_UNIFORMS[key].value = look[key] ?? BUILDING_LIGHT_DEFAULTS[key];
    }
  }

  setLightColours(look: Pick<Look, 'sunlightColour' | 'sunlightMix' | 'ambientBounceColour' | 'ambientBounceMix'>) {
    unitColour(look.sunlightColour, this.sunlight);
    unitColour(look.ambientBounceColour, this.bounce);
    this.sunlightMix = THREE.MathUtils.clamp(look.sunlightMix, 0, 1);
    this.bounceMix = THREE.MathUtils.clamp(look.ambientBounceMix, 0, 1);
  }

  /** Recolour the two light sources after exposure, dusk fill and the cloud palette are settled. */
  private colourLights(sun: THREE.DirectionalLight, sky: THREE.LightProbe) {
    const gain = SHADOW_UNIFORMS.localBounceGain.value;
    gain.setScalar(1);
    if (!this.sunlightMix && !this.bounceMix) return;

    // City materials darken a reference sunlit colour to make local shadows.
    // Keep its original hue in shade until the user chooses a bounce colour.
    const beam = this.shadowDir.y * sun.intensity;
    const level = (out: THREE.Vector3) => {
      sky.sh.getIrradianceAt(UP, out);
      return out.addScaledVector(TMP.set(sun.color.r, sun.color.g, sun.color.b), beam);
    };
    level(gain);
    const tint = (v: THREE.Vector3, hue: THREE.Vector3, amount: number) => {
      const value = v.dot(LUMA);
      v.multiplyScalar(1 - amount).addScaledVector(hue, value * amount);
    };
    if (this.bounceMix) {
      // Recolour each signed harmonic so the probe keeps its directional shading.
      for (const c of sky.sh.coefficients) tint(c, this.bounce, this.bounceMix);
      tint(gain, this.bounce, this.bounceMix);
    }
    if (this.sunlightMix) {
      const v = TMP.set(sun.color.r, sun.color.g, sun.color.b);
      tint(v, this.sunlight, this.sunlightMix);
      sun.color.setRGB(v.x, v.y, v.z);
    }
    gain.divide(level(SKY_UP).max(TMP.setScalar(1e-6)));
  }

  /**
   * The light on the world where the camera is: the sun through the air (its colour, relative luminance) onto
   * `sun`, and the sky's irradiance as harmonics onto `sky`; and the exposure, metered off them, eased toward.
   */
  light(sun: THREE.DirectionalLight, sky: THREE.LightProbe, dt: number, nearSun?: THREE.DirectionalLight) {
    this.cloudShadows.cityWide = sun;
    this.cloudShadows.cityNear = nearSun;
    // Follow the visible sun down to the horizon in Soar2. Keep a small
    // positive slope as the beam fades out to avoid a singular ground plane.
    const dir = this.shadowDir.copy(this.sunDir);
    const slope = this.naturalLight ? HORIZON_SLOPE : MIN_SHADOW_SLOPE;
    dir.y = Math.max(dir.y, slope * Math.hypot(dir.x, dir.z));
    dir.normalize();
    // Trace cloud cover on surfaces and in the air toward the visible sun.
    // After sunset only directional skylight casts shadows on the city.
    const ray = this.cloudShadows.u('csSun').value as THREE.Vector3;
    ray.copy(this.sunDir).normalize();
    if (ray.y < 0) ray.lerp(dir, THREE.MathUtils.smoothstep(-ray.y, 0, 0.04)).normalize();
    this.sunECEF.copy(this.sunDir).normalize().applyMatrix3(this.ecefRotation).normalize();
    for (const e of [this.aerial, this.sunCalc, this.skyCalc]) e.sunDirection.copy(this.sunECEF);
    this.aerial.moonDirection.copy(this.sunECEF).negate();
    const at = this.camera.position;
    this.sunCalc.target.position.copy(at);
    this.sunCalc.target.updateMatrixWorld();
    this.skyCalc.position.copy(at);
    this.skyCalc.updateMatrixWorld();
    if (!this.ready) return;
    this.sunCalc.update();
    this.skyCalc.update();
    sun.color.copy(this.sunCalc.color);
    this.filterSun(sun.color);
    sun.intensity = 1;
    sky.sh.copy(this.skyCalc.sh).scale(this.skyLightScale);
    this.lightSky(sky.sh);
    sky.intensity = 1;
    // (takram's sky light is the sky's alone, over a dark ground. soar's ground is the sea of cloud, nearly white:
    // its light, bounced up, added as the radiance of the lower half: albedo times the light on it, over pi.)
    {
      const e = this.seaIrradiance(sun.color, Math.max(this.sunDir.y / this.sunDir.length(), 0));
      // Broken cloud cover returns less energy than a solid white deck.
      const k = SEA_ALBEDO * (this.naturalLight ? 0.54 : 1) / Math.PI;
      // (A constant radiance over the lower hemisphere, projected: only the first two harmonics aren't nought.)
      sky.sh.coefficients[0].addScaledVector(TMP.set(e.r, e.g, e.b), k * 1.7725);
      sky.sh.coefficients[1].addScaledVector(TMP.set(e.r, e.g, e.b), -k * 1.5350);
    }
    // The clouds' light: the sun's, the sky's radiance from above and below, and the haze's colour (the sky's
    // radiance a little above the horizon, from the same harmonics).
    {
      const L = this.clouds.light;
      L.sun.copy(sun.color).multiplyScalar(sun.intensity);
      sky.sh.getIrradianceAt(UP, TMP); L.top.setRGB(TMP.x, TMP.y, TMP.z, THREE.LinearSRGBColorSpace).multiplyScalar(1 / Math.PI);
      sky.sh.getIrradianceAt(DOWN, TMP); L.bottom.setRGB(Math.max(TMP.x, 0), Math.max(TMP.y, 0), Math.max(TMP.z, 0), THREE.LinearSRGBColorSpace).multiplyScalar(1 / Math.PI);
      const hz = HORIZON.copy(this.sunDir).setY(0);
      if (hz.lengthSq() < 1e-6) hz.set(1, 0, 0);
      hz.normalize().negate().setY(0.08).normalize();
      sky.sh.getAt(hz, TMP);
      const side = sky.sh.getAt(HORIZON2.copy(hz).set(-hz.z, 0.08, hz.x).normalize(), SKY_UP);
      L.horizon.setRGB(Math.max((TMP.x + side.x) / 2, 0), Math.max((TMP.y + side.y) / 2, 0), Math.max((TMP.z + side.z) / 2, 0), THREE.LinearSRGBColorSpace);
    }
    // Metered on the light on level ground (the sun's, by its height, and the sky's from above): but no lower than
    // the sun's on a steep face of a third, as the clouds and the sky stay sunlit when the ground's raked.
    const elevation = this.sunDir.y / Math.max(this.sunDir.length(), 1e-6);
    const up = Math.max(elevation, 0.35 * THREE.MathUtils.clamp((elevation + 0.05) / 0.05, 0, 1));
    const v = new THREE.Vector3();
    sky.sh.getIrradianceAt(UP, v);
    const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    this.groundIrradiance = lum(sun.color.r, sun.color.g, sun.color.b) * up + lum(v.x, v.y, v.z);
    const s = this.exposureSettings;
    // (At noon the ground has about 1.2 of it: exposed at 8 there, a little under takram's own examples; the eye
    // adapts to only part of a darker sky's dimming, so dusk reads as dusk.)
    const target = Math.pow(2, s.compensation) * (s.auto ? 8 * Math.pow(1.2 / Math.max(this.groundIrradiance, 1e-5), 0.6) : s.manual);
    // (A jump of more than a stop or so is a change of look, not of light: taken at once, not adapted to.)
    const k = 1 - Math.exp(-dt * s.speed);
    // End the asymptotic tail below 1/500 of a stop. Otherwise even a
    // stationary camera keeps changing every exposure-scaled cloud colour.
    const stops = Math.abs(Math.log2(target / this.exposure));
    this.exposure = this.fresh || stops > 1.2 || (k > 0 && stops < 0.002)
      ? target : Math.exp(Math.log(this.exposure) + (Math.log(target) - Math.log(this.exposure)) * k);
    this.fresh = false;
    if (this.gl) this.gl.toneMappingExposure = this.exposure;
    this.tone.exposure = this.exposure;
    this.clouds.haze.uniforms.hazeExposure.value = this.exposure / Math.pow(2, this.exposureSettings.compensation);
    this.clouds.uniforms.get('resolveKnee')!.value = 0.25 / this.exposure;
    this.ghibliPalette();
    this.clouds.lightSoftness = this.lightSoftness;
    this.illuminate(sun, sky, elevation);
    // Separate the value lost in a cast shadow from the colour painted into it.
    const { r, g, b } = sun.color;
    const fill = this.cloudShadows.u('shadowSky').value as THREE.Vector3;
    sky.sh.getIrradianceAt(UP, fill);
    const direct = Math.max(lum(r, g, b) * sun.intensity * Math.max(elevation, 0), 0);
    const daylight = Math.max(direct + Math.max(lum(fill.x, fill.y, fill.z), 0), 1e-6);
    const sunShare = 0.9 * direct / daylight;
    // The frame-wide meter sees the sun even in covered recesses. Keep
    // enough contact shading there on bright days. AO still fades to zero
    // with its own strength control.
    this.ao.skyShare = Math.max(0.395, 1 - sunShare);
    // A silhouette still blocks directional skylight after sunset. Apply the
    // strength slider last so the user can fade it all the way to zero.
    this.cloudShadows.u('sunShare').value = (this.naturalLight ? sunShare : Math.max(0.77, sunShare)) * sun.shadow.intensity;
    SHADOW_UNIFORMS.castStrength.value = sun.shadow.intensity;
    // Use the finished diffuse fill and beam, including softness, colour
    // edits and dusk fill. Reference the same ungraded light as the meter.
    const au = this.aerial.uniforms as unknown as Map<string, THREE.Uniform>, cu = this.clouds.uniforms;
    const reference = Math.max(this.groundIrradiance, 1e-5);
    // The probe already contains light returned by the cloud sea. Sample it
    // after the Even shadows and colour controls, so a flat or single-colour
    // fill naturally brings the two hemispheres back together.
    const below = cu.get('hazeBelow')!.value as THREE.Vector3;
    sky.sh.getIrradianceAt(DOWN, below).max(TMP.setScalar(0));
    // The material has already received irradiance through its normal.
    // Apply only the remaining difference in hue to the painted shadow.
    const shift = SHADOW_UNIFORMS.bounceShift.value.setScalar(0);
    const upperY = fill.dot(LUMA), lowerY = below.dot(LUMA);
    if (!this.naturalLight && this.shadowEven < 1 && this.bounceMix < 1 && Math.min(upperY, lowerY) > 1e-6) {
      shift.copy(below).multiplyScalar(upperY / lowerY).divide(TMP.copy(fill).clampScalar(1e-6, Infinity));
      shift.subScalar(1).clampScalar(-0.5, 1).multiplyScalar(Math.min(1, lowerY / upperY));
    }
    below.multiplyScalar(1 / reference);
    cu.get('hazeFill')!.value.copy(fill).multiplyScalar(1 / reference);
    cu.get('hazeBeam')!.value.set(r, g, b).multiplyScalar(
      sun.intensity * up * THREE.MathUtils.smoothstep(elevation, 0, 0.04) / reference);
    cu.get('hazeDaylight')!.value = daylight / Math.PI;
    cu.get('hazeShadowStrength')!.value = sun.shadow.intensity;
    au.get('soarFadeFrom')!.value = FADE_FROM * cu.get('hazeFar')!.value;
    au.get('soarFadeTo')!.value = FADE_TO * cu.get('hazeFar')!.value;
    this.surfaceLight(sun, sky, elevation);
  }
  private fresh = true;

  /** The scene colour that comes out on the screen as `target` (linear) through the tone curve at the exposure in use. */
  screenColour(target: THREE.Color, out: THREE.Color) {
    return solveAgx(target, this.exposure / Math.pow(2, this.exposureSettings.compensation), this.tone.power, this.tone.sat, out);
  }

  /**
   * The Ghibli Cloud blend's palette (its toon ramp, its blue and white gradients: Blender's linear values, seen
   * through its Standard view, so these are the colours on the screen), warmed or cooled with the time of day (its
   * lit colours by the sun's colour, its shade by the sky's, each against noon's), then each solved back through
   * the tone curve (AgX and its look, at the exposure in use) for the scene value that comes out as it: so the
   * clouds are its painted colours whatever the exposure.
   */
  private ghibliPalette() {
    const t = this.clouds.toon;
    const elev = this.sunDir.y / this.sunDir.length();
    // (Solved at the exposure without its compensation, so the compensation still darkens or lightens them as it
    // does the rest: a storm's lower, a mist's higher.)
    const ex = this.exposure / Math.pow(2, this.exposureSettings.compensation), pw = this.tone.power, st = this.tone.sat;
    const solve = (c: THREE.Color, out: THREE.Color) => solveAgx(c, ex, pw, st, out);
    // The clouds' painted colours for the hour, and the sky's.
    const at = (v: number[], out: THREE.Color) => solve(PAL.setRGB(v[0], v[1], v[2], THREE.SRGBColorSpace), out);
    // (The blend's own palette: its four-stop ramp, its blue and its white. Or the four colours chosen in the
    // options, each as it's to come out on the screen.)
    const k = paintedCards(elev);
    // (The palette's two shadow tones lifted toward its half-tone by shadowLift: a cloud's shadow is light, the
    // sky's own colour a little deepened, not a dark thing.)
    const lift = this.clouds.shadowLift, mid = k.ramp[2];
    const lifted = (v: number[], n: number) => (n < 2 ? v.map((x, i) => x + (mid[i] - x) * lift) : v);
    k.ramp.forEach((v, n) => (this.clouds.customColours ? solve(PAL.copy(this.clouds.custom[n]), t.ramp[n]) : at(lifted(v, n), t.ramp[n])));
    if (!this.painted.singlePalette.value) this.clouds.awayColours.forEach((c, i) => solve(c, this.clouds.awayRamp[i]));
    this.clouds.bandPalette.solve(solve, t.ramp, this.clouds.awayRamp);
    // The palette already follows the hour and the tone curve. Share its
    // shadow chromaticity at unit luminance, including hand-edited colours.
    const shadowTint = (ramp: THREE.Color[], out: THREE.Vector4, strength: number) => {
      const anchor = PAL.copy(ramp[1]).lerp(ramp[0], 0.35);
      const level = 0.2126 * anchor.r + 0.7152 * anchor.g + 0.0722 * anchor.b;
      if (level > 1e-6 && this.clouds.customColours) {
        out.set(anchor.r / level, anchor.g / level, anchor.b / level, strength);
      } else out.set(1, 1, 1, 0);
    };
    shadowTint(t.ramp, SHADOW_UNIFORMS.cloudShadowColour.value, this.cloudShadeMix);
    if (!this.painted.singlePalette.value) shadowTint(this.clouds.awayRamp, SHADOW_UNIFORMS.awayShadowColour.value, this.clouds.uniforms.get('directionalClouds')!.value);
    at(k.blue, t.blue);
    at(k.white, t.white);
    this.painted.update(true, elev, solve, ex);
    // Keep an explicit single-colour backdrop as an artist override.
    if (this.naturalLight && !this.painted.uniforms.get('paintSingle')!.value)
      this.painted.uniforms.get('paintOn')!.value = 0;
    this.clouds.oppositeSky.copy(this.painted.uniforms.get('paintAnti')!.value);
  }

  protected lightSky(_probe: THREE.SphericalHarmonics3) {}
  protected filterSun(_beam: THREE.Color) {}
  protected surfaceLight(_sun: THREE.DirectionalLight, _sky: THREE.LightProbe, _elevation: number) {}

  protected illuminate(sun: THREE.DirectionalLight, sky: THREE.LightProbe, elevation: number) {
    // (Under the painted sky, as the sun goes: the world lit by that sky's glow, so the buildings and she aren't cut
    // out black against it, as takram's twilight alone leaves them.)
    {
      const dusk = 1 - THREE.MathUtils.smoothstep(elevation, -0.02, 0.14);
      const mid = this.painted.uniforms.get('paintMid')!.value as THREE.Color, low = this.painted.uniforms.get('paintHorizon')!.value as THREE.Color;
      const c0 = sky.sh.coefficients[0];
      c0.x += (mid.r + low.r) * 1.1 * dusk; c0.y += (mid.g + low.g) * 1.1 * dusk; c0.z += (mid.b + low.b) * 1.1 * dusk;
    }
    // Shift the balance toward skylight after metering so the eye doesn't darken the
    // whole picture in response.
    sky.sh.scale(1 + 1.8 * this.lightSoftness);
    sun.intensity = this.sunIntensity * (1 - 0.12 * this.lightSoftness);
    // Keep the lit planes warm against the extra blue fill. Low sun is already warm.
    const warmth = this.lightSoftness * THREE.MathUtils.smoothstep(elevation, 0.08, 0.6);
    sun.color.r *= 1 + 0.22 * warmth;
    sun.color.b *= 1 - 0.6 * warmth;
    shapeSkyFill(sky.sh, this.shadowDir, this.shadowEven);
    this.colourLights(sun, sky);
  }

  /** The light on the sea of cloud: the sun's by its height and the sky's from above (before the bounce is added). */
  protected seaIrradiance(beam: THREE.Color, up: number): THREE.Color {
    const v = SKY_UP.set(0, 0, 0);
    this.skyCalc.sh.getIrradianceAt(UP, v);
    return SEA.setRGB(beam.r * up + v.x, beam.g * up + v.y, beam.b * up + v.z, THREE.LinearSRGBColorSpace);
  }

}

/** Prepare the shared Three.js scene, actor atlas and cloud geometry once per
 * frame. Each raster backend owns its targets, scene draw and finishing passes. */
export abstract class RasterScene extends Lighting {
  protected readonly worldCamera?: WorldCamera;
  protected abstract get worldTarget(): THREE.WebGLRenderTarget;
  protected abstract resize(width: number, height: number): void;
  protected abstract updateCamera(): void;
  protected abstract draw(dt: number): void;
  abstract setBloom(on: boolean): void;
  abstract setPaint(radius: number, from: number): void;
  abstract setFrameSettings(settings: FrameSettings): void;
  readonly cityShadow: CityShadow;
  schoolLight?: SchoolLight;
  readonly edges: LayerPass;
  readonly wisps: LayerPass;
  protected readonly hazeRatio = new THREE.Uniform(1);
  /** The same roots mask the building lines and cast the independent player shadow. */
  private player?: { roots: THREE.Object3D[]; at: THREE.Vector3; on: boolean };
  private readonly actors: ActorShadows;
  private readonly pendingActors = new Set<THREE.Object3D>();
  private readonly playerParts = new WeakSet<THREE.Object3D>();
  private soldiersOn = false;
  // (Its depth from 3 m sunward of her to 150 m past her: tight, so its bias is centimetres, not tens of them, and
  // her shadow starts at her feet even under a low sun.)
  private readonly playerCam = new THREE.OrthographicCamera(-PLAYER_REACH, PLAYER_REACH, PLAYER_REACH, -PLAYER_REACH, PLAYER_NEAR, PLAYER_FAR);

  constructor(protected readonly renderer: THREE.WebGLRenderer, protected readonly scene: THREE.Scene, camera: THREE.PerspectiveCamera, sunDir: THREE.Vector3, base: string, clouds: readonly Cloud[] | CloudBake) {
    const city = new CityShadow(renderer);
    super(camera, sunDir, base, clouds, renderer, city);
    this.cityShadow = city;
    // (The world's frame cleared to nothing, alpha too: where there's no world, only what's see-through is in it.)
    renderer.setClearColor(0x000000, 0);
    if (renderer.capabilities.reversedDepthBuffer) this.worldCamera = new WorldCamera();
    const view = this.worldCamera ?? camera;
    scene.add(pencilDepthMask());
    this.edges = new LayerPass(scene, view, EDGE_LAYER, this.clouds);
    scene.add(this.occluder = this.clouds.makeOccluder(renderer.capabilities.logarithmicDepthBuffer, view));
    Object.assign(this.occluder.material, { stencilRef: CLOUD_STENCIL, stencilWriteMask: CLOUD_STENCIL, stencilZPass: THREE.ReplaceStencilOp });
    this.skyDepth = restoreSkyDepth(this.clouds.makeOccluder(renderer.capabilities.logarithmicDepthBuffer, view, true));
    scene.add(this.skyDepth);
    this.actors = new ActorShadows(renderer);
    this.cloudShadows.u('tPlayer').value = this.actors.target.depthTexture;
    this.cloudShadows.u('soldierViewProj').value = this.actors.soldierViewProj;
    this.cloudShadows.u('playerBias').value = 0.06 / (PLAYER_FAR - PLAYER_NEAR);
    this.wisps = new LayerPass(scene, view, SEE_THROUGH_LAYER, this.clouds);
  }

  // Standalone lighting and cloud studies set quality without the game panel.
  setQuality(quality: Quality, nearCloudRange = 0) {
    this.setFrameSettings(resolveFrameSettings({ quality, nearCloudRange, cloudSharp: this.clouds.sharp }, 'webgl'));
  }

  /** Blanks the world behind fully opaque cloud. */
  private readonly occluder: ReturnType<CloudsEffect['makeOccluder']>;
  private readonly skyDepth: THREE.Group;
  private sized = { w: 0, h: 0, ratio: 0 };
  private depthRange = { near: 0, far: 0 };

  playerShadow(roots: THREE.Object3D[]) { this.player = { roots, at: new THREE.Vector3(), on: false }; }
  batchPlayerShadow(root: THREE.Object3D) { this.actors.batchPlayer(root); }
  prepareActors(...roots: THREE.Object3D[]) {
    for (const root of roots) this.pendingActors.add(root);
  }
  playerAt(x: number, y: number, z: number, on: boolean, soldiers = false) {
    this.clouds.uniforms.get('cloudHazePlayer')!.value.set(x, y, z);
    this.clouds.haze.setPlayerAltitude(y);
    if (!this.player) return;
    this.player.at.set(x, y, z);
    this.player.on = on;
    this.soldiersOn = soldiers;
  }

  /** Compile hidden models with the output colour space, depth convention and
   * lights of their first draw. Three traverses hidden children too. */
  prepareShaders(roots: readonly THREE.Object3D[], layer = 0) {
    const r = this.renderer, view = this.worldCamera ?? this.camera;
    const target = r.getRenderTarget(), depth = r.state.buffers.depth;
    const reversed = depth.getReversed(), mask = view.layers.mask;
    try {
      r.setRenderTarget(this.worldTarget);
      depth.setReversed(!!this.worldCamera);
      view.layers.set(layer);
      const programs = r.info.programs, first = programs?.length ?? 0;
      for (const root of roots) {
        // Compilation alone leaves the first texture upload until the
        // model enters view. Upload the shared maps while loading the rig.
        for (const material of r.compile(root, view, this.scene)) {
          if (!(material instanceof THREE.MeshLambertMaterial)) continue;
          if (material.map) r.initTexture(material.map);
          if (material.normalMap) r.initTexture(material.normalMap);
        }
      }
      // Three defers shader reflection until the first draw. Finish the
      // new programs together, after all the compile requests are queued.
      if (programs) for (let i = first; i < programs.length; i++) programs[i].getUniforms();
    } finally {
      view.layers.mask = mask;
      depth.setReversed(reversed);
      r.setRenderTarget(target);
    }
  }

  /** Compile alone misses the atlas overrides, morph textures and the GPU's
   * first actual draw. Use the same passes before their normal clears, with
   * just the newly loaded actors, including hidden equipment and empty pools. */
  private drawPendingActors() {
    const r = this.renderer, view = this.worldCamera ?? this.camera;
    const stage = new THREE.Scene(), restore: (() => void)[] = [];
    // Borrow the world transforms and lights without reparenting anything.
    stage.matrixWorldAutoUpdate = false;
    this.scene.traverseVisible(o => { if (o instanceof THREE.Light) stage.children.push(o); });
    const target = r.getRenderTarget(), input = this.worldTarget;
    const viewport = input.viewport.clone(), mask = view.layers.mask;
    const auto = r.autoClear, refresh = r.shadowMap.needsUpdate;
    const depth = r.state.buffers.depth, reversed = depth.getReversed();
    const atlas = this.cloudShadows.u('tPlayer'), texture = atlas.value;
    try {
      for (const root of this.pendingActors) {
        stage.children.push(root);
        root.traverse(o => {
          if (!o.visible) { o.visible = true; restore.push(() => { o.visible = false; }); }
          if (!(o instanceof THREE.Mesh)) return;
          if (o.frustumCulled) { o.frustumCulled = false; restore.push(() => { o.frustumCulled = true; }); }
          if (o instanceof THREE.InstancedMesh && !o.count) {
            o.count = 1;
            restore.push(() => { o.count = 0; });
          }
          const geo = o.geometry;
          if (geo instanceof THREE.InstancedBufferGeometry && !geo.instanceCount) {
            geo.instanceCount = 1;
            restore.push(() => { geo.instanceCount = 0; });
          }
        });
      }
      r.autoClear = r.shadowMap.needsUpdate = false;
      input.viewport.set(0, 0, 1, 1);
      r.setRenderTarget(input);
      depth.setReversed(!!this.worldCamera);
      for (const layer of [0, SEE_THROUGH_LAYER]) {
        view.layers.set(layer);
        r.render(stage, view);
      }
      depth.setReversed(false);
      atlas.value = null;
      this.playerCam.layers.set(PLAYER_LAYER);
      this.actors.draw(r, stage, this.playerCam, true, this.camera.position, this.shadowDir);
      this.pendingActors.clear();
    } finally {
      for (const undo of restore) undo();
      atlas.value = texture;
      depth.setReversed(reversed);
      view.layers.mask = mask;
      input.viewport.copy(viewport);
      r.autoClear = auto;
      r.shadowMap.needsUpdate = refresh;
      r.setRenderTarget(target);
    }
  }

  /** Draws the frame (in place of renderer.render(scene, camera)). */
  render(dt: number) {
    // The atlas, world, pencil and wisps all use the same pose. Three
    // otherwise walks the whole hierarchy (including every bone) per pass.
    const scene = this.scene, auto = scene.matrixWorldAutoUpdate;
    if (auto) scene.updateMatrixWorld();
    scene.matrixWorldAutoUpdate = false;
    try {
      this.drawFrame(dt);
    } finally {
      scene.matrixWorldAutoUpdate = auto;
    }
  }

  private drawFrame(dt: number) {
    const r = this.renderer;
    const sun = this.clouds.shadowLight;
    const shadowsOn = r.shadowMap.enabled && !!sun?.castShadow && sun.shadow.intensity > 0;
    if (this.cityShadow.update(this.shadowDir, shadowsOn, this.camera.position)) this.clouds.restart();
    if (r.shadowMap.enabled) { r.shadowMap.autoUpdate = false; r.shadowMap.needsUpdate = this.shadowsStale; this.shadowsStale = !this.shadowsKept; }
    // Moving figures have their own depth pass, separate from the cached city.
    const pl = this.player, on = !!pl && pl.on;
    const cs = this.cloudShadows.uniforms;
    cs.get('playerOn')!.value = on ? 1 : 0;
    cs.get('soldiersOn')!.value = on && this.soldiersOn ? 1 : 0;
    // Only samples actually covered by her body or shawl block the pencil.
    // Mark newly loaded meshes even with cast shadows turned off. Draw after
    // opaque buildings so a wall hiding her cannot leave a hole in the ink.
    if (pl) for (const root of pl.roots) root.traverse((o) => {
      if (this.playerParts.has(o) || o.layers.isEnabled(PLAYER_LAYER)) return;
      this.playerParts.add(o);
      this.actors.includePlayerPart(o);
      if (o instanceof THREE.Group || o instanceof THREE.Mesh) o.renderOrder = 1;
      if (!(o instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
        // Preserve the shawl's two-sided coverage and any cutouts when
        // replacing solid front faces with the atlas depth material.
        if (material.side !== THREE.FrontSide || material.alphaTest || material.transparent) material.allowOverride = false;
        material.stencilWrite = true;
        // Charcoal already receives moving shadows. Only unlit parts
        // still need the actor shadow applied in the cloud pass.
        if (material.stencilRef !== CHARCOAL_STENCIL && material.stencilRef !== FIGURE_STENCIL) {
          material.stencilRef = PLAYER_STENCIL;
        }
        material.stencilZPass = THREE.ReplaceStencilOp;
      }
    });
    if (this.pendingActors.size) this.drawPendingActors();
    if (pl && on) {
      const pc = this.playerCam, dir = this.shadowDir;
      pc.up.set(0, 1, 0);
      if (Math.abs(dir.y) > 0.99) pc.up.set(0, 0, 1);
      pc.position.copy(pl.at).addScaledVector(dir, 40);
      pc.lookAt(pl.at);
      pc.updateMatrixWorld();
      pc.layers.set(PLAYER_LAYER);
      (cs.get('playerViewProj')!.value as THREE.Matrix4).multiplyMatrices(pc.projectionMatrix, pc.matrixWorldInverse);
      // Two-sided cloth and cutouts keep their own shader in the depth
      // pass. Never sample the atlas while it is bound for drawing.
      const atlas = this.cloudShadows.u('tPlayer');
      atlas.value = null;
      cs.get('playerOn')!.value = 0;
      try {
        this.actors.draw(r, this.scene, pc, this.soldiersOn, this.camera.position, dir);
      } finally {
        atlas.value = this.actors.target.depthTexture;
        cs.get('playerOn')!.value = 1;
      }
    }
    // The cloud layer is complete before the world draws. Put its depth
    // down first and the same pixels stay blank without shading a wall.
    const first = this.naturalLight && optimized('cloudsFirst');
    this.occluder.renderOrder = first ? -Infinity : Infinity;
    this.occluder.material.depthWrite = this.occluder.material.stencilWrite = first;
    this.skyDepth.visible = first;
    // Adaptive resolution may change the pixel ratio without resizing the page.
    r.getSize(SIZE);
    const ratio = r.getPixelRatio();
    this.hazeRatio.value = ratio;
    if (SIZE.x !== this.sized.w || SIZE.y !== this.sized.h || ratio !== this.sized.ratio) {
      this.sized = { w: SIZE.x, h: SIZE.y, ratio };
      this.resize(SIZE.x, SIZE.y);
    }
    if (this.depthRange.near !== this.camera.near || this.depthRange.far !== this.camera.far) {
      this.depthRange = { near: this.camera.near, far: this.camera.far };
      this.updateCamera();
    }
    // Have the cloud mask ready for the world's MSAA pass. The cloud draws must leave any
    // pending refresh of the directional shadow map to the world.
    const updateShadows = r.shadowMap.needsUpdate;
    r.shadowMap.needsUpdate = false;
    this.schoolLight?.draw(r, this.camera, dt);
    this.clouds.prepare(r, dt);
    r.shadowMap.needsUpdate = updateShadows;
    // Clouds read the last completed map. A refresh in the world pass
    // below changes its contents for the next frame.
    if (updateShadows && sun?.castShadow && (sun.shadow.autoUpdate || sun.shadow.needsUpdate)) this.clouds.restart();
    if (!this.worldCamera) return this.draw(dt);
    this.worldCamera.copy(this.camera, false);
    this.worldCamera.updateProjectionMatrix();
    r.state.buffers.depth.setReversed(true);
    try {
      this.draw(dt);
    } finally {
      r.state.buffers.depth.setReversed(false);
    }
  }

}

export function conventionalDepth(pass: EffectPass) {
  // EffectPass.readDepth already converts reversed depth to conventional depth.
  // Use the corresponding conventional getViewZ from Three's packing chunk.
  pass.fullscreenMaterial.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <packing>',
      '#undef USE_REVERSED_DEPTH_BUFFER\n#include <packing>\n#define USE_REVERSED_DEPTH_BUFFER');
  };
}

export class Picture extends RasterScene {
  readonly composer: EffectComposer;
  protected get worldTarget() { return this.composer.inputBuffer; }
  private readonly worldPass: WorldPass;
  /** The pass the tone curve is in, with the bloom when that's on (see setBloom). */
  private tonePass: ColourPass;
  private bloomOn = false;
  private readonly cloudPass: ColourPass;
  private readonly hazeBlur: ColourPass[];

  constructor(...args: ConstructorParameters<typeof RasterScene>) {
    super(...args);
    const { renderer, scene, camera } = this;
    // (4x MSAA on the world: its rebar, window grids and far towers are finer than a pixel, and shimmer without it.)
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 4, stencilBuffer: true });
    // The composer alternates buffers. Lighting and tone mapping write only full-screen
    // pixels to the second one. At full detail wisps use the first buffer's MSAA.
    this.composer.outputBuffer.samples = 0;
    const view = this.worldCamera ?? camera;
    const world = this.worldPass = new WorldPass(scene, view);
    world.clearPass.stencil = true;
    this.composer.addPass(world);
    this.composer.addPass(this.edges);
    this.composer.addPass(new EffectPass(camera, this.ao, this.cloudShadows, this.aerial));
    this.cloudPass = new ColourPass(camera, this.clouds);
    this.composer.addPass(this.cloudPass);
    this.composer.addPass(this.wisps);
    this.hazeBlur = [true, false].map(horizontal => {
      const pass = new ColourPass(camera, new HazeBlur(horizontal, this.hazeRatio));
      pass.enabled = false;
      this.composer.addPass(pass);
      return pass;
    });
    // (Without the bloom by default: it's a good share of the frame for a faint glow round the sun. See setBloom.)
    this.tonePass = new ColourPass(camera, this.tone);
    this.composer.addPass(this.tonePass);
    // (The picture repainted, over the finished colours and before the antialiasing: see PaintEffect.)
    this.paint = new PaintEffect(this.clouds);
    this.paintPass = new PaintPass(camera, this.paint);
    this.paintPass.enabled = false;
    this.composer.addPass(this.paintPass);
    // The silhouettes already have 4x MSAA. Full-strength SMAA can flip the blend direction as a thin
    // edge moves across a bright cloud, making pixels brighten again while the building covers them.
    this.smaa = new SMAAEffect();
    this.smaa.blendMode.blendFunction = BlendFunction.NORMAL;
    this.finalPass = new FinalPass(camera, this.smaa, this.paintPass);
    this.composer.addPass(this.finalPass);
    if (this.worldCamera) {
      // The MSAA attachment, resolve and stable copy must have matching formats.
      this.composer.inputBuffer.depthTexture!.type = THREE.FloatType;
      this.composer.outputBuffer.depthTexture!.type = THREE.FloatType;
      this.edges.uniforms.tSceneDepth.value!.type = THREE.FloatType;
      for (const pass of this.composer.passes) {
        if (!(pass instanceof EffectPass) || !pass.needsDepthTexture) continue;
        conventionalDepth(pass);
      }
    }
  }

  override setHazeProfile(profile: HazeProfile | null, away?: Pick<ViewHaze, 'hazeProfile' | 'haze'>) {
    super.setHazeProfile(profile, away);
    for (const pass of this.hazeBlur) pass.enabled = this.clouds.haze.uniforms.hazeHasBlur.value;
  }

  private readonly smaa: SMAAEffect;
  private readonly finalPass: FinalPass;
  /** The picture repainted in touches of paint (PaintEffect). */
  readonly paint: PaintEffect;
  private readonly paintPass: PaintPass;

  private effectAA = true;

  setFrameSettings({ quality, nearCloudRange, nativeClouds, multisampleEffects }: FrameSettings) {
    this.clouds.sharp = nativeClouds;
    this.clouds.setQuality(quality, nearCloudRange);
    this.paint.setPerformanceMode(!quality.richPaint);
    this.finalPass.enabled = quality.smaa;
    this.effectAA = multisampleEffects;
    this.updateOutput();
  }

  /**
   * The paint filter: how broad its touches are (page pixels; 0: off, and its pass not run at all), and from how far
   * off it's at its full breadth (m: nothing nearer than a fifth of that is touched, so she's drawn as she is).
   */
  setPaint(radius: number, from: number) {
    this.paintPass.enabled = radius > 0.05;
    this.updateOutput();
    this.paintSet = [radius, from];
    this.paint.set(radius * this.renderer.getPixelRatio(), from);
  }
  private paintSet: [number, number] = [0, 40];

  // Geometry keeps four coverage samples. SMAA controls which pass
  // writes to the canvas independently of translucent effect sampling.
  private updateOutput() {
    const direct = !this.finalPass.enabled;
    // Tone mapping consumes the composite before paint needs this target.
    // Both blur passes run together, leaving tone mapping the same input.
    const scratch = this.effectAA ? undefined : this.paintPass.target;
    this.cloudPass.outputOverride = scratch;
    this.wisps.inputOverride = scratch;
    this.hazeBlur[0].inputOverride = scratch;
    this.hazeBlur[1].outputOverride = scratch;
    this.tonePass.inputOverride = scratch;
    this.finalPass.renderToScreen = !direct;
    this.paintPass.renderToScreen = direct && this.paintPass.enabled;
    this.tonePass.renderToScreen = direct && !this.paintPass.enabled;
  }

  /**
   * The bloom on or off. Off, it's taken out of the pass altogether (not just turned down to nothing), so it costs
   * nothing: its blur over the picture's mipmaps is a good share of the frame.
   */
  setBloom(on: boolean) {
    if (on === this.bloomOn) return;
    this.bloomOn = on;
    const passes = this.composer.passes, at = passes.indexOf(this.tonePass);
    // (Not disposed: that would dispose its effects too, the tone curve and the bloom, which are kept.)
    this.composer.removePass(this.tonePass);
    this.tonePass = on ? new ColourPass(this.camera, this.bloom, this.tone) : new ColourPass(this.camera, this.tone);
    this.composer.addPass(this.tonePass, at);
    this.updateOutput();
  }

  protected resize(width: number, height: number) {
    const ratio = this.renderer.getPixelRatio();
    // At reduced resolution each SMAA tap reaches farther across the
    // painted edge. Scale its weight down to keep moving sills stable.
    this.smaa.blendMode.opacity.value = 0.25 * Math.min(1, ratio);
    this.composer.setSize(width, height, false);
  }

  protected updateCamera() {
    this.composer.setMainCamera(this.camera);
    if (this.worldCamera) this.worldPass.mainCamera = this.worldCamera;
  }

  protected draw(dt: number) {
    this.paint.set(this.paintSet[0] * this.renderer.getPixelRatio(), this.paintSet[1]);
    this.composer.render(dt);
  }
}

// The sample spacing varies with depth, but the eight sector weights are
// functions of the integer offsets alone. Bake them once, skipping zero
// contributions. Each tap still reads the picture just once.
const PAINT_RADIUS = 3;
export function paintKernel(language: 'glsl' | 'wgsl' = 'glsl', r = PAINT_RADIUS, lean = false) {
  const zeta = 2 / r, cross = 0.58;
  const eta = (zeta + Math.cos(cross)) / Math.sin(cross) ** 2;
  const totals = new Array<number>(8).fill(0);
  const taps = [];
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
    const u = x / r, v = y / r, d2 = u * u + v * v;
    if (d2 > 1.05) continue;
    const a = (u - v) * Math.SQRT1_2, b = (u + v) * Math.SQRT1_2;
    const sector = (along: number, across: number) => Math.max(0, along + zeta - eta * across * across) ** 2;
    const weights = [
      sector(v, u), sector(b, a), sector(-u, v), sector(-a, b),
      sector(-v, u), sector(-b, a), sector(u, v), sector(a, b),
    ];
    const scale = Math.exp(-3.125 * d2) / Math.max(weights.reduce((w, z) => w + z), 1e-5);
    for (let k = 0; k < 8; k++) {
      weights[k] *= scale;
      totals[k] += weights[k];
    }
    taps.push({ x, y, weights });
  }
  if (lean) {
    // Let the texture filter average neighbours that lean the same way:
    // four taps in each diagonal quarter and the outer two on each axis.
    const groups = new Map<string, typeof taps>();
    for (const tap of taps) {
      const { x, y } = tap, far = !x || !y ? +(Math.abs(x + y) > 1) : 0;
      const key = `${Math.sign(x)},${Math.sign(y)},${far}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(tap);
    }
    taps.length = 0;
    for (const group of groups.values()) {
      const weights = new Array<number>(8).fill(0);
      let x = 0, y = 0, total = 0;
      for (const tap of group) {
        const w = tap.weights.reduce((sum, v) => sum + v);
        x += tap.x * w; y += tap.y * w; total += w;
        tap.weights.forEach((v, k) => weights[k] += v);
      }
      taps.push({ x: x / total, y: y / total, weights });
    }
  }
  let code = '';
  for (const { x, y, weights } of taps) {
    const wgsl = language === 'wgsl';
    const offset = `vec2${wgsl ? 'f' : ''}(${lean ? `${x.toFixed(6)}, ${y.toFixed(6)}` : `${x}.0, ${y}.0`}) * stepPx * texelSize`;
    const sample = !x && !y ? 'inputColor' : wgsl
      ? `textureSampleLevel(hdr, linear, uv + ${offset}, 0)` : `texture2D(inputBuffer, uv + ${offset})`;
    code += `c = sqrt(max(${sample}.rgb, ${wgsl ? 'vec3f(0)' : '0.0'}));\n`;
    if (lean) code += 'v = vec4(c, dot(c, c));\n';
    weights.forEach((w, k) => {
      if (!w) return;
      const weight = (w / totals[k]).toFixed(10);
      code += lean ? `m[${k}] += v * ${weight};\n` : wgsl
        ? `m[${k}] += vec4f(c, dot(c, c)) * ${weight};\n`
        : `m[${k}] += c * ${weight}; sq[${k}] += c * c * ${weight};\n`;
    });
  }
  return code;
}
const PAINT_KERNEL = paintKernel();
const LEAN_PAINT_KERNEL = paintKernel('glsl', PAINT_RADIUS, true);

/**
 * The finished picture repainted: a generalized Kuwahara filter (Papari's eight sectors of a disc, with Kyprianidis
 * and Kang's polynomial weights in place of his Gaussians), which lays each pixel in from whichever side of it is
 * the most even. Fine detail (a far tower's hundred windows, a texture's grain) goes to flat touches of colour and
 * edges stay where they are, as a brush leaves them: the stock way to a painted picture (Kyprianidis et al.'s
 * "Image and Video Abstraction by Anisotropic Kuwahara Filtering", and write-ups since). The same over the whole
 * picture but near the camera, where its breadth falls away to nothing: she, a cel on a painted background, is
 * drawn as she is. Over the screen's own colours (after the tone curve), so it weighs evenness as the eye does.
 */
export class PaintEffect extends Effect {
  setPerformanceMode(on: boolean) {
    if (on === this.defines.has('FAST_PAINT')) return;
    if (on) this.defines.set('FAST_PAINT', '1');
    else this.defines.delete('FAST_PAINT');
    this.setChanged();
  }

  private setLean(on: boolean) {
    if (on === this.defines.has('LEAN_PAINT')) return;
    if (on) this.defines.set('LEAN_PAINT', '1');
    else this.defines.delete('LEAN_PAINT');
    this.setChanged();
  }

  constructor(clouds: CloudsEffect, selective = false, edgeBlend = '') {
    super('PaintEffect', /* glsl */ `
      uniform float paintRadius, paintFrom;
      #ifdef SELECTIVE_PAINT
        uniform sampler2D paintGuide;
        uniform vec2 paintTravel;

        // Only on the finished image, after Soar2 saved its history.
        // Restore the slope of resolved strokes without sharpening an
        // isolated glint or introducing new light/dark outlines.
        vec3 fineDetail(vec2 uv, vec3 centre, float z) {
          vec2 x = vec2(texelSize.x, 0.), y = vec2(0., texelSize.y);
          vec3 a = textureLod(inputBuffer, uv - x, 0.).rgb;
          vec3 b = textureLod(inputBuffer, uv + x, 0.).rgb;
          vec3 c = textureLod(inputBuffer, uv - y, 0.).rgb;
          vec3 d = textureLod(inputBuffer, uv + y, 0.).rgb;
          vec3 loX = min(a, b), loY = min(c, d);
          vec3 hiX = max(a, b), hiY = max(c, d);
          vec3 lo = min(centre, min(loX, loY));
          vec3 hi = max(centre, max(hiX, hiY));
          vec3 span = hi - lo;
          float range = max(span.r, max(span.g, span.b));
          float gain = smoothstep(0.006, 0.042, range) * (1. - smoothstep(0.26, 0.65, range));
          // Use the middle pair in each channel. One bright sample
          // across a joint shouldn't carve a dark line into its neighbour.
          vec3 detail = centre - 0.5 * (max(loX, loY) + min(hiX, hiY));
          // Back off smoothly when a thin stem travels by a pixel or
          // more. Changing the display gain never extends its trail.
          float travel = paintTravel.x + paintTravel.y / max(0.1, z);
          float amount = mix(1.12, 0.38, smoothstep(0.12, 1.35, travel));
          return clamp(centre + amount * gain * detail, lo, hi);
        }
      #endif
      uniform sampler2D tClouds, tBasePigment;
      uniform vec3 edgeWash;
      uniform float textureStrength, olRatio, foldWash;
      #ifdef EDGE_BLEND
        ${edgeBlend}
        uniform float edgeStrength;
        void paintOver(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor);
        void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
          paintOver(inputColor, uv, depth, outputColor);
          outputColor.rgb = max(vec3(0.), outputColor.rgb + edgeStrength * edgeBlend(uv, inputColor.rgb));
        }
        void paintOver(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
      #else
        void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
      #endif
        // (How far off this is: the sky and the clouds, with no depth, as far as can be.)
        float far = depth >= 1.0 ? 1e6 : -getViewZ(depth);
        float radius = paintRadius * smoothstep(0.2 * paintFrom, paintFrom, far);
        #ifdef SELECTIVE_PAINT
          // Sharpen nearby solids (including the unpainted features of
          // the face). Keep the atmospheric wash on the far city and sky.
          vec4 guide = textureLod(paintGuide, uv, 0.);
          if (guide.z == 0.) { outputColor = inputColor; return; }
          float focus = guide.z > 0. ? 1. - smoothstep(0.8 * paintFrom, 4. * paintFrom, guide.z) : 0.;
          vec3 resolved = inputColor.rgb;
          if (focus > 0.) resolved = mix(resolved, fineDetail(uv, resolved, guide.z), focus);
          float reach = smoothstep(0.35 * paintFrom, 1.8 * paintFrom, abs(guide.z));
          float finish = (1. - focus) * reach * smoothstep(0., 0.29, guide.w);
          if (finish <= 0. || radius < 0.6) { outputColor = vec4(resolved, inputColor.a); return; }
        #endif
        #ifdef FAST_PAINT
          // A cross-shaped filter follows the depth ramp of the full
          // brush. Reduce each tap's weight at a colour boundary.
          if (radius < 0.6) { outputColor = inputColor; return; }
          vec2 stepPx = texelSize * min(0.72 * radius, 1.0);
          vec4 sum = vec4(inputColor.rgb, 1.0);
          for (int i = 0; i < 4; i++) {
            vec2 axis = i < 2 ? vec2(stepPx.x, 0.0) : vec2(0.0, stepPx.y);
            vec3 tap = texture(inputBuffer, uv + (i % 2 == 0 ? axis : -axis)).rgb;
            vec3 delta = tap - inputColor.rgb;
            sum += vec4(tap, 1.0) / (1.0 + 2.0 * dot(delta, delta));
          }
          #ifdef SELECTIVE_PAINT
            outputColor = vec4(mix(resolved, sum.rgb / sum.a, 0.54 * finish), inputColor.a);
          #else
            outputColor = vec4(sum.rgb / sum.a, inputColor.a);
          #endif
        #else
        // Preserve individual drops at a painted silhouette. A full
        // Kuwahara sector here would replace them with the flat sky.
        float wash = min(1.0, edgeWash.x * textureStrength);
        float protect = 0.0;
        if (wash > 0.0 && depth >= 1.0) {
          vec2 reach = edgeWash.y * olRatio * texelSize;
          vec2 gradient = vec2(
            textureLod(tClouds, uv + vec2(reach.x, 0), 0.0).a - textureLod(tClouds, uv - vec2(reach.x, 0), 0.0).a,
            textureLod(tClouds, uv + vec2(0, reach.y), 0.0).a - textureLod(tClouds, uv - vec2(0, reach.y), 0.0).a);
          protect = wash * smoothstep(0.0, 1.0, length(gradient));
        }
        // A fold can be completely opaque on both sides. Preserve fine
        // marks only where the cloud brush actually moved pigment.
        if (foldWash * textureStrength > 0.0 && depth >= 1.0) {
          vec4 base = textureLod(tBasePigment, uv, 0.0);
          vec4 cloud = textureLod(tClouds, uv, 0.0);
          float change = length(cloud.rgb - base.rgb) / max(length(cloud.rgb + base.rgb), 0.0001);
          float mark = smoothstep(0.005, 0.045, change) * smoothstep(0.95, 1.0, base.a);
          protect = max(protect, min(0.82, 1.75 * foldWash * textureStrength) * mark);
        }
        radius *= 1.0 - 0.78 * protect;
        if (radius < 0.6) { outputColor = inputColor; return; }
        // (Its taps no further apart than a pixel and a bit: sparser, and edges come out in steps.)
        float stepPx = min(radius / ${PAINT_RADIUS}.0, 1.35);
        #ifdef LEAN_PAINT
          vec3 c;
          vec4 v, m[8];
          for (int k = 0; k < 8; k++) m[k] = vec4(0.0);
          ${LEAN_PAINT_KERNEL}
          vec4 acc = vec4(0.0);
          for (int k = 0; k < 8; k++) {
            float sigma2 = abs(m[k].a - dot(m[k].rgb, m[k].rgb));
            acc += vec4(m[k].rgb, 1.0) / (1.0 + min(500.0 * sigma2, 100.0));
          }
        #else
        vec3 c, m[8], sq[8];
        for (int k = 0; k < 8; k++) { m[k] = vec3(0.0); sq[k] = vec3(0.0); }
        ${PAINT_KERNEL}
        vec4 acc = vec4(0.0);
        for (int k = 0; k < 8; k++) {
          vec3 mean = m[k];
          vec3 var = abs(sq[k] - mean * mean);
          float sigma2 = var.r + var.g + var.b;
          // A gentler falloff keeps neighbouring sectors contributing as a fine edge moves between
          // them. A minimum weight keeps the result finite even at high contrast.
          float wk = 1.0 / (1.0 + min(500.0 * sigma2, 100.0));
          acc += vec4(mean * wk, wk);
        }
        #endif
        vec3 painted = acc.rgb / acc.w;
        #ifdef SELECTIVE_PAINT
          outputColor = vec4(mix(resolved, painted * painted, 0.62 * finish), inputColor.a);
        #else
          outputColor = vec4(painted * painted, inputColor.a);
        #endif
        #endif
      }`, {
      attributes: EffectAttribute.CONVOLUTION | EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['paintRadius', new THREE.Uniform(0)], ['paintFrom', new THREE.Uniform(40)],
        ['tClouds', clouds.uniforms.get('tClouds')!], ['edgeWash', clouds.uniforms.get('edgeWash')!],
        ['tBasePigment', clouds.basePigment], ['foldWash', clouds.foldWash],
        ['olRatio', clouds.uniforms.get('olRatio')!], ['textureStrength', clouds.uniforms.get('textureStrength')!],
      ]),
    });
    if (selective) {
      this.defines.set('SELECTIVE_PAINT', '1');
      this.uniforms.set('paintGuide', new THREE.Uniform(null));
      this.uniforms.set('paintTravel', new THREE.Uniform(new THREE.Vector2()));
      this.uniforms.set('edgeStrength', new THREE.Uniform(0));
      this.setLean(optimized('leanKuwahara'));
      onOptimization(key => { if (key === 'leanKuwahara') this.setLean(optimized(key)); });
    }
  }
  /** Smooth the picture's edges by this much in the same pass (0: leave them to a later one). */
  setEdgeBlend(strength: number) {
    this.uniforms.get('edgeStrength')!.value = strength;
    if ((strength > 0) === this.defines.has('EDGE_BLEND')) return;
    if (strength > 0) this.defines.set('EDGE_BLEND', '1');
    else this.defines.delete('EDGE_BLEND');
    this.setChanged();
  }
  /** Its breadth (the screen's own pixels) and from how far off it's at that (m). */
  set(radius: number, from: number) { this.uniforms.get('paintRadius')!.value = Math.max(radius, 0); this.uniforms.get('paintFrom')!.value = Math.max(from, 1); }
}

/**
 * AgX (Troy Sobotka's), as Benjamin Wrensch's real-time fit has it, with its look: an ASC CDL power and saturation
 * after the curve. AgX's base is deliberately flat (it keeps everything, for grading after); its "Punchy" look
 * (power 1.35, saturation 1.4) is the one meant to be seen. `punch` runs from the base (0) to Punchy (1).
 * In place of postprocessing's AgX, which has no look.
 */
export class AgxEffect extends Effect {
  constructor() {
    super('AgxEffect', /* glsl */ `
      uniform float agxExposure, agxPower, agxSat;
      uniform bool grayscale;
      uniform vec4 grade;
      uniform vec4 gradeTint;
      float softLight(float b, float s) {
        float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b);
        return s <= 0.5 ? b - (1.0 - 2.0 * s) * b * (1.0 - b) : b + (2.0 * s - 1.0) * (d - b);
      }
      vec3 agxContrast(vec3 x) {
        vec3 x2 = x * x, x4 = x2 * x2;
        return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        const mat3 inset = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                                0.0784335999999992, 0.878468636469772, 0.0784336,
                                0.0792237451477643, 0.0791661274605434, 0.879142973793104);
        const mat3 outset = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
                                 -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
                                 -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
        const float minEv = -12.47393, maxEv = 4.026069;
        vec3 v = inset * max(inputColor.rgb * agxExposure, vec3(1e-10));
        v = (clamp(log2(v), minEv, maxEv) - minEv) / (maxEv - minEv);
        v = agxContrast(v);
        // The look (ASC CDL power and saturation), in AgX's own encoding, before it's undone.
        float luma = dot(v, vec3(0.2126, 0.7152, 0.0722));
        v = pow(max(v, vec3(0.0)), vec3(agxPower));
        luma = dot(v, vec3(0.2126, 0.7152, 0.0722));
        v = luma + agxSat * (v - luma);
        v = outset * v;
        #ifdef SOFT_GAMUT
          // Roll off colour near the display boundary along a line from
          // neutral. Clamping the red channel alone flattens sunset clouds.
          float gray = clamp(dot(v, vec3(0.2126, 0.7152, 0.0722)), 0., 1.);
          float neutral = mix(gray, max(0., min(v.r, min(v.g, v.b))), 0.60);
          vec3 travel = v - neutral;
          vec3 boundary = max(travel / max(1e-6, 1. - neutral), -travel / max(1e-6, neutral));
          float reach = max(boundary.r, max(boundary.g, boundary.b));
          const float knee = 0.17;
          if (reach > 1. - knee) {
            float shoulder = 1. - knee * knee / (reach + 2. * knee - 1.);
            v = neutral + travel * (shoulder / reach);
          }
        #endif
        // The grade, on the finished picture (as CSS's brightness, contrast and saturate filters, then a tint laid over
        // it soft-light): brightness, contrast, saturation in grade.xyz, the tint's colour and amount in gradeTint.
        if (grade.w > 0.5) {
          v = clamp(v, 0.0, 1.0) * grade.x;
          v = (v - 0.5) * grade.y + 0.5;
          float l = dot(v, vec3(0.2126, 0.7152, 0.0722));
          v = clamp(l + grade.z * (v - l), 0.0, 1.0);
          vec3 t = vec3(softLight(v.r, gradeTint.r), softLight(v.g, gradeTint.g), softLight(v.b, gradeTint.b));
          v = mix(v, t, gradeTint.a);
        }
        vec3 finalRGB = pow(max(v, vec3(0.0)), vec3(2.2));
        if (grayscale) finalRGB = vec3(dot(finalRGB, vec3(0.2126, 0.7152, 0.0722)));
        outputColor = vec4(finalRGB, inputColor.a);
      }`, {
      uniforms: new Map<string, THREE.Uniform>([
        ['grayscale', new THREE.Uniform(false)],
        ['agxExposure', new THREE.Uniform(1)], ['agxPower', new THREE.Uniform(1.35)], ['agxSat', new THREE.Uniform(1.4)],
        ['grade', new THREE.Uniform(new THREE.Vector4(1, 1, 1, 0))], ['gradeTint', new THREE.Uniform(new THREE.Vector4(1, 1, 1, 0))],
      ]),
    });
  }
  power = 1.35;
  sat = 1.4;
  set grayscale(v: boolean) { this.uniforms.get('grayscale')!.value = v; }
  set exposure(v: number) { this.uniforms.get('agxExposure')!.value = v; }
  /** The grade: brightness, contrast and saturation (1: as it is), and a tint (sRGB hex) laid over soft-light by `amount`. */
  setGrade(brightness: number, contrast: number, saturation: number, tint: string, amount: number) {
    const c = new THREE.Color(tint);
    const on = brightness !== 1 || contrast !== 1 || saturation !== 1 || amount > 0;
    (this.uniforms.get('grade')!.value as THREE.Vector4).set(brightness, contrast, saturation, on ? 1 : 0);
    // (The colour as CSS would take it: its sRGB values.)
    c.convertLinearToSRGB();
    (this.uniforms.get('gradeTint')!.value as THREE.Vector4).set(c.r, c.g, c.b, amount);
  }
  /** From AgX's base (0) to its Punchy look (1); past 1, further. */
  set punch(p: number) { this.power = 1 + 0.35 * p; this.sat = 1 + 0.4 * p; this.uniforms.get('agxPower')!.value = this.power; this.uniforms.get('agxSat')!.value = this.sat; }
}

/**
 * The sky, as takram's aerial perspective draws it, made soar's.
 *
 * No horizon: the sky all the way down. takram draws the planet's ground below the horizon; soar's world floats in
 * the sky, so below the horizon it's the sky again, mirrored about it (the same air, lit the same, darkening to the
 * same blue straight down as straight up), without the sun's or the moon's disc a second time. In the Ghibli look,
 * the painted sky (paintsky.ts) over it by day.
 *
 * At a silhouette, shade the covered samples at their own brightness. Preserve coverage in [0,1] for the
 * cloud composite (EffectPass clamps alpha). Only pixels with zero coverage become pure sky.
 *
 * The surface shader controls the local-to-sky colour transition. The atmosphere softens contrast
 * with distance. Only the final fade at the draw limit dissolves the world into the sky itself.
 */
function paintTheSky(aerial: AerialPerspectiveEffect) {
  const e = aerial as unknown as { getFragmentShader(): string; setFragmentShader(s: string): void };
  let src = e.getFragmentShader();
  const main = 'void mainImage(const vec4 inputColor, const vec2 uv, out vec4 outputColor) {';
  const depth = 'float depth = readDepthValue(depthBuffer, uv);';
  const logDepth = 'depth = reverseLogDepth(depth, cameraNear, cameraFar);';
  const skyFrom = '    #ifdef SKY\n    outputColor.rgb = getSkyRadiance(', skyTo = '    outputColor.a = 1.0;\n    #else // SKY';
  const world = '  outputColor = vec4(radiance, inputColor.a);';
  if ([main, depth, logDepth, skyFrom, skyTo, world].some((k) => src.split(k).length !== 2)) { console.warn('soar: takram\'s aerial perspective has changed; its sky is left as it is'); return; }
  const a = src.indexOf(skyFrom), b = src.indexOf(skyTo) + skyTo.length;
  src = src.slice(0, a) + `    #ifdef SKY
    outputColor.rgb = soarSky(rayDirection, shadowLength, fragmentAngle, true);
    outputColor.rgb += inputColor.rgb;
    outputColor.a = 0.0;
    #else // SKY` + src.slice(b);
  // postprocessing's readDepth already converts logarithmic depth to projection depth.
  src = src.replace(logDepth, '').replace(depth, `
  #ifdef SOAR_SUN_COVERAGE
    // ContactLight shares alpha between coverage and direct light.
    // Use coverage alone for depth and unpremultiplication, then pass
    // the original alpha on to the cloud composite.
    inputColor.a = min(1., 2. * resolved.a);
  #endif
  float depth = surfaceDepth(uv, readDepth(uv), inputColor.a);
  if (inputColor.a > 0.0) {
    inputColor.rgb /= inputColor.a;
    // A subpixel bar can miss the depth sample in every neighbouring pixel. Preserve its coverage.
    if (depth >= 1.0) { outputColor = vec4(inputColor.rgb, resolved.a); return; }
  }`);
  src = src.replace(world, `  {
    float dist_ = length(viewPosition);
    // Only the original painted look preserves the surface hue through air.
    if (!singlePalette) {
      const vec3 y_ = vec3(0.2126, 0.7152, 0.0722);
      float surfaceValue_ = dot(inputColor.rgb, y_);
      float airValue_ = dot(radiance, y_);
      float chroma_ = min(1.0, airValue_ / max(surfaceValue_, 1e-6));
      radiance = airValue_ + chroma_ * (inputColor.rgb - surfaceValue_);
    }
    // Keep the actual sky at the draw limit, including the physical night sky.
    if (dist_ > soarFadeFrom) {
      vec3 sky_ = soarSky(rayDirection, shadowLength, fragmentAngle, false);
      radiance = mix(radiance, sky_, smoothstep(soarFadeFrom, soarFadeTo, dist_));
    }
  }
  outputColor = vec4(radiance, resolved.a);`);
  src = src.replace(main, `uniform float soarFadeFrom;
uniform float soarFadeTo;
uniform vec3 skyScatter, atmosphereTint;
${SKY_TRANSMISSION}
${PAINTED_SKY_GLSL}
${SURFACE_DEPTH_GLSL}
/** Sky radiance along an Earth-centred ray. Only open sky sees the disc. */
vec3 soarSky(vec3 dir, float shadowLength, float fragmentAngle, bool disc) {
  vec3 up = normalize(vCameraPosition);
  float h = dot(dir, up);
  // Both the background and the clouds' haze use the same world-space sky gradient.
  mat3 toWorld = transpose(mat3(worldToECEFMatrix));
  if (singlePalette) {
    // Below the horizon the cloud sea intercepts the view. Continue the
    // horizon radiance into its gaps without reflecting the solar disc.
    vec3 trans = vec3(0.);
    vec3 above = normalize(dir - min(0., h) * up + 0.0001 * up);
    vec3 radiance;
    if (disc && h > 0. && paintDay < 1.) {
      // At night the full atmosphere shader also draws the moon.
      radiance = getSkyRadiance(vCameraPosition, dir, shadowLength, sunDirection, moonDirection, moonAngularRadius, lunarRadianceScale, fragmentAngle);
    } else radiance = GetSkyRadiance(vCameraPosition, above, shadowLength, sunDirection, trans);
    radiance *= skyTransmission(h);
    radiance += skyScatter * (1.0 - 0.55 * max(h, 0.));
    radiance *= atmosphereTint;
    radiance = paintSingle ? paintMid : skyWithEdits(radiance, dir, up, sunDirection, h);
    if (disc && paintSunShape.x > 0. && h > 0.) {
      float radius = paintSunShape.x;
      float span = max(0.00001, 0.52 * fragmentAngle);
      float r = length(dir - sunDirection);
      float mask = 1. - smoothstep(radius - span, radius + span, r);
      // Bound the peak before bloom so a tiny transmission through
      // dense cloud cannot punch a white hole in the bank.
      vec3 sun = trans * GetSolarRadiance();
      float peak = max(max(sun.r, sun.g), sun.b);
      radiance += sun * (mask * 24. / (24. + peak));
    }
    return max(radiance, vec3(0.));
  }
  if (paintOn > 0.5 && paintDay > 0.999) return paintedSky(toWorld * dir, toWorld * up, toWorld * sunDirection, disc);
  vec3 sky;
  if (h < 0.0 || !disc) { vec3 t_; sky = GetSkyRadiance(vCameraPosition, h < 0.0 ? dir - 2.0 * h * up : dir, shadowLength, sunDirection, t_); }
  else sky = getSkyRadiance(vCameraPosition, dir, shadowLength, sunDirection, moonDirection, moonAngularRadius, lunarRadianceScale, fragmentAngle);
  if (paintOn > 0.5) sky = mix(sky, paintedSky(toWorld * dir, toWorld * up, toWorld * sunDirection, disc), paintDay);
  return sky;
}
` + main.replace('inputColor', 'resolved') + '\n  vec4 inputColor = resolved;');
  e.setFragmentShader(src);
}

const PAL = new THREE.Color();

const LUMA = new THREE.Vector3(0.2126, 0.7152, 0.0722);
// A swatch supplies hue and saturation. The current hour supplies luminance.
function unitColour(hex: string, out: THREE.Vector3) {
  const c = new THREE.Color(hex);
  out.set(c.r, c.g, c.b);
  const value = out.dot(LUMA);
  if (value > 0) out.divideScalar(value);
  else out.setScalar(1);
}
const UP = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0), HORIZON = new THREE.Vector3(), HORIZON2 = new THREE.Vector3();
const TMP = new THREE.Vector3(), SIZE = new THREE.Vector2(), SKY_UP = new THREE.Vector3(), SEA = new THREE.Color();
/** The sea of cloud's albedo, for the light it bounces up. */
const SEA_ALBEDO = 0.6;

/**
 * Ambient occlusion, from the depth buffer alone (so the world isn't drawn again for its normals, as N8AO and
 * postprocessing's SSAO would: that's most of a frame here). As UE's SSAO: the surface's normal from the depth's
 * own slope, a dozen taps in a spiral up to `radius` (metres), each counted by how far above the surface's plane it
 * is, faded out with distance; and laid on the sky light's share of the light only (`skyShare`), as UE's AO darkens
 * indirect light, not the sun's.
 */
export class OcclusionEffect extends Effect {
  constructor(private cam: THREE.PerspectiveCamera) {
    super('OcclusionEffect', /* glsl */ `
      uniform mat4 aoProj, aoProjInv;
      uniform float aoIntensity, aoRadius, skyShare;
      ${SURFACE_NORMAL_GLSL}
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        outputColor = inputColor;
        if (depth >= 1.0 || aoIntensity <= 0.0) return;
        vec3 p = surfaceViewAt(uv, depth, aoProjInv);
        float far = -p.z;
        if (far > 400.0) return;
        // Ease the projected radius towards a tenth of the image height up close.
        // Use the same reach in 3D so the head and shawl don't shade the roof at the feet.
        vec2 projected = 0.5 * vec2(aoProj[0][0], aoProj[1][1]) / max(far, 0.1);
        float span = aoRadius * projected.y / 0.1;
        float reach = aoRadius * inversesqrt(1.0 + span * span);
        vec2 radius = reach * projected;
        if (radius.y < 1.5 * texelSize.y) return;
        vec3 n = surfaceViewNormal(uv, depth, aoProjInv);
        // A shared set of offsets stamps a copy of the player on the roof at each tap.
        // Interleaved gradient noise rotates the spiral per pixel, fixed across frames.
        float angle = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        vec2 axis = vec2(cos(angle), sin(angle));
        mat2 turn = mat2(axis, vec2(-axis.y, axis.x));
        float occ = 0.0;
        for (int i = 0; i < 12; i++) {
          // Equal steps in radius concentrate samples near contact.
          float t = (float(i) + 0.5) / 12.0, a = float(i) * 2.39996;
          vec2 at = uv + (turn * vec2(cos(a), sin(a))) * radius * t;
          if (any(lessThan(at, vec2(0.0))) || any(greaterThan(at, vec2(1.0)))) continue;
          vec3 d = surfaceViewAt(at, readDepth(at), aoProjInv) - p;
          float l = length(d);
          occ += max(dot(d, n) / max(l, 1e-3) - 0.15, 0.0) * (1.0 - smoothstep(reach * 0.4, reach * 1.4, l));
        }
        float open_ = 1.0 - min(occ / 12.0 * 1.6, 1.0);
        float ao = mix(1.0, open_ * open_, min(aoIntensity, 1.0) * (1.0 - smoothstep(250.0, 400.0, far)));
        outputColor.rgb *= 1.0 - min(skyShare * aoIntensity, 1.0) * (1.0 - ao);
      }`, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['aoProj', new THREE.Uniform(new THREE.Matrix4())],
        ['aoProjInv', new THREE.Uniform(new THREE.Matrix4())],
        ['aoIntensity', new THREE.Uniform(1)],
        ['aoRadius', new THREE.Uniform(2)],
        ['skyShare', new THREE.Uniform(0.3)],
      ]),
    });
  }
  /** How strong (0 off, 1 full; above 1 also reaches into the sun's light). */
  set intensity(v: number) { this.uniforms.get('aoIntensity')!.value = v; }
  set radius(v: number) { this.uniforms.get('aoRadius')!.value = v; }
  set skyShare(v: number) { this.uniforms.get('skyShare')!.value = v; }
  override update() {
    this.uniforms.get('aoProj')!.value.copy(this.cam.projectionMatrix);
    this.uniforms.get('aoProjInv')!.value.copy(this.cam.projectionMatrixInverse);
  }
}
