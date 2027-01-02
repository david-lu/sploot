import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute, EffectPass, type Pass } from 'postprocessing';
import { COMPOSITE_GLSL, type CloudsEffect } from '../../../soar/src/cloudvol';
import { AIR_COLUMN_GLSL } from '../../../soar/src/hazeLighting';
import { FADE_FROM } from '../../../soar/src/paintsky';
import { conventionalDepth } from '../../../soar/src/takram';
import { AIR_TABLE, type AirTable } from '../airTable';
import { cloudBody } from '../cloudBody';
import type { SimpleClouds } from './clouds';
import { SHAFT_LIGHT_GLSL, type Sunlight } from '../sunlight';

const MAIN = '  void mainImage(';
const SHARED_GLSL = COMPOSITE_GLSL.slice(0, COMPOSITE_GLSL.indexOf(MAIN));
// Merged with the contact light, which has the same constant.
const COMPOSE_GLSL = COMPOSITE_GLSL.replace(MAIN, '  void composeView(').replace(/\bSIGMA\b/g, 'PUFF_SIGMA');

// The strokes that pull wet colour around a cloud, straight from the pass
// that used to lay them on a texture of their own, now one call at each pixel.
// They keep their width in the picture whatever the size of the cloud march.
const CLOUD_BRUSH_GLSL = cloudBody.slice(cloudBody.indexOf('  // Compare a neighbour'))
  .replace('void main()', 'vec4 cloudBrush(vec2 vUv)')
  .replace('gl_FragColor = vec4(0.);', 'vec4 painted = vec4(0.);').replaceAll('gl_FragColor', 'painted')
  .replaceAll('return;', 'return painted;').replace(/}\s*$/, '  return painted;\n  }\n')
  .replace('vec2(textureSize(tCur, 0))', '0.67 / texelSize')
  .replace(/\btCurDist\b/g, 'tCloudDist').replace(/\btCur\b/g, 'tClouds').replace(/\btFront\b/g, 'tCloudNear')
  .replace(/\bdifference\b/g, 'bodyDifference').replace(/\bswath\b/g, 'bodySwath').replace(/\bbrush\(/g, 'bodyBrush(');

// Rays across and down, then distances. Two more tiles hold what depends on
// the ray alone. Distances grow by a fixed ratio from the eye.
const WIDTH = 128, HEIGHT = 84, ACROSS = 5, DOWN = 4, STOPS = ACROSS * DOWN - 2, NEAR = 60, FAR = 22000;
// The edge of a shaft is much sharper than the haze. On the coarse grid it
// breaks into steps that crawl along it as the view turns.
const FINE = 2;
const TILES_GLSL = /* glsl */ `
  const vec2 viewGrid = vec2(${WIDTH}., ${HEIGHT}.), glowGrid = ${FINE}. * viewGrid, viewTiles = vec2(${ACROSS}., ${DOWN}.);
  const float viewStops = ${STOPS}., viewNear = ${NEAR}.;
  const float viewRate = ${((STOPS - 1) / Math.log(1 + FAR / NEAR)).toFixed(6)};
  // Shafts of sunlight, painted haze and physical air. One texture holds all
  // three, since the picture's pass is close to its limit of sixteen. The
  // shafts fill the lower part and the other two share the rest.
  const float viewGlow = 0., viewPaint = 1., viewAir = 2., glowShare = ${(FINE / (FINE + 1)).toFixed(6)};
  float viewStop(float i) { return viewNear * (exp(i / viewRate) - 1.); }
`;

/** Lights every column of air once per ray and distance. */
class Columns extends Effect {
  constructor(private readonly clouds: CloudsEffect, uniforms: Map<string, THREE.Uniform>) {
    super('ViewAirColumns', /* glsl */ `
      #undef AIR_VOLUME
      #undef SKY_RAYS
      vec2 columnUV;
      #define AIR_UV columnUV
      #define SHAFT_TEXEL ${(1 / (FINE * HEIGHT)).toFixed(6)}
    ` + SHARED_GLSL + /* glsl */ `
      #ifndef SHARED_AIR
        uniform sampler2D tAirLight, tAirLoss;
        ${AIR_COLUMN_GLSL}
      #endif
      uniform sampler2D tAirBroad, tAir;
      uniform float soarFadeTo;
      ${SHAFT_LIGHT_GLSL.replaceAll('phase(', 'lobe(')}
      ${TILES_GLSL}
      vec4 airTile(float x, float y) {
        vec2 grid = vec2(${AIR_TABLE.width}., ${AIR_TABLE.height}.);
        return textureLod(tAir, 0.5 * ((columnUV * (grid - 1.) + 0.5) / grid + vec2(x, y)), 0.);
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        // Three sets of tiles. See the constants above.
        bool isGlow = uv.y < glowShare;
        float part = isGlow ? viewGlow : 1. + floor(2. * uv.x);
        vec2 grid = isGlow ? glowGrid : viewGrid;
        vec2 at = isGlow ? vec2(uv.x, uv.y / glowShare) : vec2(fract(2. * uv.x), (uv.y - glowShare) / (1. - glowShare));
        vec2 tile = floor(at * viewTiles);
        float stop = tile.y * viewTiles.x + tile.x;
        // The outer texel centres lie on the edges of the picture.
        columnUV = ((at * viewTiles - tile) * grid - 0.5) / (grid - 1.);
        vec3 ray = rayAt(columnUV);
        float metres = stop < viewStops ? viewStop(stop) : airEnds.w;
        vec4 w = airWeights(metres);
        float loss = dot(w, textureLod(tAirLoss, columnUV, 0.));
        float light = dot(w, textureLod(tAirLight, columnUV, 0.));
        float broad = dot(w, textureLod(tAirBroad, columnUV, 0.));
        vec4 tau = airTile(1., 0.);
        if (stop < viewStops) {
          outputColor = vec4(0., 0., 0., 1.);
          if (part > 0.) outputColor = vec4(0.);
          if (stop == 0.) return;
          if (part == viewGlow) {
            // In front of clouds. The composite eases the veil over stone.
            vec3 glow = shaftAir(vec3(0.), ray, metres, 0., 1., 0., light, loss, broad);
            outputColor = vec4(glow, shaftAir(vec3(1.), ray, metres, 0., 1., 0., light, loss, broad).g - glow.g);
            return;
          }
          if (part == viewPaint) {
            // Weight colour by depth, so thin air adds no stray tint.
            vec4 air = airColumn(ray, metres, viewAlong(ray, skyAlong(ray)), false, 0.);
            outputColor = vec4(air.rgb * air.a, air.a);
            return;
          }
          float x = min(1., metres / soarFadeTo), bend = 4. * tau.a - 2.;
          outputColor = vec4(max(vec3(0.), x * (airTile(0., 1.).rgb + x * airTile(1., 1.).rgb)),
            tau.g * x * (1. + bend * (x - 1.)));
          return;
        }
        // What only the open sky sees.
        vec3 glow = shaftAir(vec3(0.), ray, 60000., 1., 0., 0., light, loss, broad);
        if (stop == viewStops) {
          vec3 sky = skyAlong(ray);
          outputColor = part == viewGlow ? vec4(glow, 1.) : part == viewPaint ? vec4(sky, 1.) : skyMist(viewAlong(ray, sky), ray);
        } else {
          // The sun's disc, bounded as in the full sky, and the colour of
          // the physical air's extinction relative to green.
          outputColor = part == viewGlow ? vec4(shaftAir(vec3(1.), ray, 60000., 1., 0., 0., light, loss, broad) - glow, 1.)
            : part == viewPaint ? vec4(24. * vec3(airTile(0., 1.).a, airTile(1., 1.).a, airTile(0., 0.).a), 1.)
            : vec4(tau.rgb / max(tau.g, 1e-6), 1.);
        }
      }`, {
      blendFunction: BlendFunction.SRC, uniforms, defines: clouds.defines as Map<string, string>,
    });
    clouds.addEventListener('change', () => this.setChanged());
  }

  override update() { this.clouds.update(); }
}

// Reads the painted haze in place of the columns that the general shader
// works out at every pixel.
const VIEW_GLSL = /* glsl */ `
  #define VIEW_AIR
  uniform sampler2D tView;
  ${TILES_GLSL}
  vec3 viewSky;
  vec4 viewMist;
  vec4 viewTexel(float part, vec2 uv, float i) {
    vec2 grid = part == viewGlow ? glowGrid : viewGrid;
    vec2 tile = vec2(mod(i, viewTiles.x), floor(i / viewTiles.x));
    vec2 at = ((uv * (grid - 1.) + 0.5) / grid + tile) / viewTiles;
    return textureLod(tView, part == viewGlow ? vec2(at.x, glowShare * at.y)
      : vec2(0.5 * (at.x + part - 1.), mix(glowShare, 1., at.y)), 0.);
  }
  // The nearer of the two tiles around a distance and the share of the other.
  // Blend on the distance itself, since optical depth grows with metres.
  struct ViewSpan { vec2 uv; float low; float t; };
  ViewSpan viewSpan(vec2 uv, float metres) {
    metres = min(metres, 0.999 * viewStop(viewStops - 1.));
    float low = floor(clamp(log(1. + metres / viewNear) * viewRate, 0., viewStops - 1.001));
    float from = viewStop(low);
    return ViewSpan(uv, low, clamp((metres - from) / (viewStop(low + 1.) - from), 0., 1.));
  }
  vec4 viewRead(float part, ViewSpan s) { return mix(viewTexel(part, s.uv, s.low), viewTexel(part, s.uv, s.low + 1.), s.t); }
  vec4 paintedAir(vec2 uv, float metres) {
    vec4 air = viewRead(viewPaint, viewSpan(uv, metres));
    return vec4(air.rgb / max(air.a, 1e-7), air.a);
  }
`;

/** The deck and the skyline past the city, which depend on the ray alone.
 * They sit behind everything, so a quarter of the pixels is enough: no
 * silhouette in front of them is resolved here. */
class Deck extends Effect {
  constructor(private readonly clouds: CloudsEffect, uniforms: Map<string, THREE.Uniform>) {
    super('ViewDeck', /* glsl */ `
      ${VIEW_GLSL}
      const vec3 viewOpen = vec3(0.);
      vec4 surfaceAir(vec2 uv, float metres) { return paintedAir(uv, metres); }
    ` + SHARED_GLSL + /* glsl */ `
      bool hidden(vec2 uv) {
        if (textureLod(tCloudDist, uv, 0.).a >= max(distantViewCutoff, 0.995)) return true;
        float depth = readDepth(uv);
        return depth < 1. && textureLod(inputBuffer, uv, 0.).a >= 1. && distanceFade(distAt(uv, depth)) == 0.;
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        outputColor = vec4(0.);
        vec2 o = 0.8 * texelSize;
        if (hidden(uv) && hidden(uv + o) && hidden(uv - o) && hidden(uv + vec2(o.x, -o.y)) && hidden(uv - vec2(o.x, -o.y))) return;
        vec3 ray = rayAt(uv);
        viewSky = viewTexel(viewPaint, uv, viewStops).rgb;
        viewMist = viewTexel(viewAir, uv, viewStops);
        float band = 1. - smoothstep(0.055, 0.24, abs(ray.y)), metres;
        vec4 deck = distantView(uv, ray, viewAlong(ray, viewSky), vec4(mix(viewSky, viewMist.rgb, viewMist.a), band), metres);
        outputColor = vec4(deck.rgb * deck.a, deck.a);
      }`, {
      blendFunction: BlendFunction.SRC, attributes: EffectAttribute.DEPTH, uniforms, defines: clouds.defines as Map<string, string>,
    });
    clouds.addEventListener('change', () => this.setChanged());
  }

  override update() { this.clouds.update(); }
}

/** Every kind of air, the clouds and the distant deck over
 * the resolved world, in one visit to each pixel. */
class Composite extends Effect {
  constructor(private readonly clouds: CloudsEffect, uniforms: Map<string, THREE.Uniform>) {
    super('SimplePicture', /* glsl */ `
      ${VIEW_GLSL}
      #define CLOUD_BRUSH
      vec4 cloudBrush(vec2 at);
      // The deck fills the upper half and the wisps the lower.
      uniform sampler2D tViewDeck;
      uniform vec2 halfSize;
      uniform bool wispsOn;
      vec3 viewOpen;
      // The wall in this pixel has looked up its tiles already.
      ViewSpan viewHere;
      vec4 surfaceAir(vec2 uv, float metres) {
        vec4 air = viewRead(viewPaint, viewHere);
        return vec4(air.rgb / max(air.a, 1e-7), air.a);
      }
      vec2 halfAt(vec2 uv, float from) {
        return vec2(uv.x, from + 0.5 * clamp(uv.y, 0.5 / halfSize.y, 1. - 0.5 / halfSize.y));
      }
      vec4 viewDeck(vec2 uv) {
        vec4 deck = textureLod(tViewDeck, halfAt(uv, 0.5), 0.);
        return vec4(deck.rgb / max(deck.a, 1e-5), deck.a);
      }
    ` + COMPOSE_GLSL + /* glsl */ `
      uniform highp sampler2D tStreaks;
      uniform vec3 brushOrigin;
    ` + CLOUD_BRUSH_GLSL + /* glsl */ `
      void mainImage(const in vec4 resolved, const in vec2 uv, const in float depth, out vec4 result) {
        vec3 ray = rayAt(uv);
        float wall = distAt(uv, depth);
        float disc = length(ray - sunWorld), span = max(0.00001, 0.52 * length(dFdx(ray) + dFdy(ray)));
        // ContactLight shares alpha between coverage and direct light.
        float coverage = min(1., 2. * resolved.a);
        // Nothing of the sky shows on a whole surface nearer than this, and no
        // cloud takes up its colour.
        bool near = coverage == 1. && textureLod(tCloudDist, uv, 0.).w == 0. && wall < horizonStart && wall < ${FADE_FROM.toFixed(3)} * hazeFar;
        viewSky = viewOpen = vec3(0.);
        viewMist = vec4(0.);
        if (!near) {
          viewSky = viewOpen = viewTexel(viewPaint, uv, viewStops).rgb;
          viewMist = viewTexel(viewAir, uv, viewStops);
          if (paintSunShape.x > 0. && ray.y > 0. && disc < paintSunShape.x + span)
            viewOpen += viewTexel(viewPaint, uv, viewStops + 1.).rgb * (1. - smoothstep(paintSunShape.x - span, paintSunShape.x + span, disc));
        }
        vec4 lit = vec4(viewOpen + resolved.rgb, 0.);
        if (coverage > 0.) {
          lit = vec4(resolved.rgb / coverage, resolved.a);
          float d = surfaceDepth(uv, depth, coverage);
          // A subpixel bar can miss the depth sample in every neighbour.
          if (d < 1.) {
            float metres = d == depth ? wall : distAt(uv, d);
            viewHere = viewSpan(uv, metres);
            vec4 air = viewRead(viewAir, viewHere);
            lit.rgb = lit.rgb * exp(-air.a * viewTexel(viewAir, uv, viewStops + 1.).rgb) + air.rgb;
            lit.rgb = mix(lit.rgb, viewOpen, distanceFade(metres));
          } else viewHere = viewSpan(uv, 6e4);
        }
        composeView(lit, uv, depth, result);

        // The veil and shafts in front of whatever this pixel shows.
        float fade = distanceFade(wall);
        vec4 cloud = textureLod(tCloudDist, uv, 0.);
        float front = cloud.x / max(cloud.w, 0.001);
        float contact = smoothstep(-max(1., cloud.y), max(1., cloud.y), wall - front);
        float cover = cloud.w * (1. - distanceFade(front)) * mix(contact, 1., fade);
        vec3 glow = vec3(0.), through = vec3(1.);
        if (fade > 0. || cover > 0.) {
          glow = viewTexel(viewGlow, uv, viewStops).rgb;
          through = viewTexel(viewGlow, uv, viewStops + 1.).rgb;
        }
        vec3 openGlow = glow, openThrough = through;
        if (fade < 1.) {
          // Looking away from the sun the stone already carries much of the
          // sky's return, most of all on the middle rows of towers.
          float mu = clamp(dot(ray, sunWorld), -1., 1.);
          float stone = smoothstep(0., 0.27, dot(hazeBeam, hazeLuma)) * (0.74 + 0.26 * smoothstep(0.44, 0.76, sunWorld.y))
            * (1. - smoothstep(0.05, 0.93, mu)) * smoothstep(120., 790., wall) * (1. - smoothstep(1660., 4100., wall))
            * min(1., 1.5 * skyBrushwork);
          ViewSpan here = viewHere;
          if (coverage < 1.) here = viewSpan(uv, wall);
          vec4 veil = viewRead(viewGlow, here);
          veil.rgb *= 1. - 0.70 * stone;
          veil.a = 1. - (1. - veil.a) * (1. + 0.25 * stone);
          glow = mix(veil.rgb, glow, fade);
          through = mix(vec3(veil.a), through, fade);
        }
        if (cover > 0.) {
          vec4 veil = viewRead(viewGlow, viewSpan(uv, mix(min(wall, front), front, fade)));
          float mist = upperHaze.y > 0. ? 1. - exp(-upperHazePath(ccViewInv[3].y, ray.y, front).x) : 0.;
          glow = mix(glow, mix(veil.rgb, openGlow, mist), cover);
          through = mix(through, mix(vec3(veil.a), openThrough, mist), cover);
        }
        if (wispsOn) {
          vec4 wisp = textureLod(tViewDeck, halfAt(uv, 0.), 0.);
          result.rgb = result.rgb * (1. - min(1., wisp.a)) + wisp.rgb;
        }
        result.rgb = result.rgb * through + glow;
      }`, {
      blendFunction: BlendFunction.SRC, attributes: EffectAttribute.DEPTH, uniforms,
      defines: clouds.defines as Map<string, string>,
    });
    clouds.addEventListener('change', () => this.setChanged());
  }

  override update() { this.clouds.update(); }
}

/** Sets the additive particles to leave alpha alone, so a layer of its own
 * keeps how much of the picture behind it each one hides. */
function keepCoverage(scene: THREE.Scene, layer: number) {
  scene.traverse(object => {
    if (!object.layers.isEnabled(layer)) return;
    for (const material of [(object as THREE.Mesh).material].flat()) {
      if (material?.blending !== THREE.AdditiveBlending) continue;
      material.blendSrc = material.premultipliedAlpha ? THREE.OneFactor : THREE.SrcAlphaFactor;
      material.blending = THREE.CustomBlending;
      material.blendDst = THREE.OneFactor;
      material.blendSrcAlpha = THREE.ZeroFactor;
      material.blendDstAlpha = THREE.OneFactor;
    }
  });
}

/** Contact light, air, clouds, sky and the tone curve over the scene, in one
 * full-size pass. The air between the eye and every pixel comes from one
 * small volume of inscattered light and transmittance. Silhouettes keep
 * their own depth at every pixel. */
export class SimplePicture {
  private readonly volume = new THREE.WebGLRenderTarget(FINE * WIDTH * ACROSS, (FINE + 1) * HEIGHT * DOWN, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly deckTarget = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly halfSize = new THREE.Uniform(new THREE.Vector2(1, 1));
  private readonly wispsOn = new THREE.Uniform(false);
  private readonly columns: EffectPass;
  private readonly deckPass: EffectPass;
  private readonly graded: EffectPass;
  private readonly plain: EffectPass;
  /** The tone curve alone, for a look that blurs its haze in scene light. */
  readonly develop: EffectPass;
  private readonly passes: EffectPass[];
  private readonly colour = new THREE.Color();
  private frame = 0;

  constructor(private readonly camera: THREE.PerspectiveCamera, private readonly clouds: CloudsEffect,
    private readonly airTable: AirTable, private readonly sunlight: Sunlight, volume: SimpleClouds, contact: Effect, tone: Effect) {
    const shared = clouds.uniforms as Map<string, THREE.Uniform>, sun = sunlight.uniforms as Map<string, THREE.Uniform>;
    this.columns = new EffectPass(camera, new Columns(clouds, new Map([...shared, ...sun,
      ['tAirBroad', sun.get('tScattered')!], ['tAir', airTable.uniforms.get('tAir')!],
      ['soarFadeTo', airTable.uniforms.get('soarFadeTo')!]])));
    const tables = new Map([...shared, ['tView', new THREE.Uniform(this.volume.texture)],
      ['tViewDeck', new THREE.Uniform(this.deckTarget.texture)],
      ['halfSize', this.halfSize], ['wispsOn', this.wispsOn],
      ['tStreaks', new THREE.Uniform(volume.streaks)], ['brushOrigin', new THREE.Uniform(volume.brushOrigin)]]);
    this.deckPass = new EffectPass(camera, new Deck(clouds, tables));
    const composite = new Composite(clouds, tables);
    this.graded = new EffectPass(camera, contact, composite, tone);
    this.plain = new EffectPass(camera, contact, composite);
    this.develop = new EffectPass(camera, tone);
    this.passes = [this.columns, this.deckPass, this.graded, this.plain, this.develop];
  }

  initialize(renderer: THREE.WebGLRenderer, depth: THREE.DepthTexture, reversed: boolean) {
    for (const pass of this.passes) pass.initialize(renderer, true, THREE.HalfFloatType);
    for (const pass of this.passes.slice(1)) {
      if (!pass.needsDepthTexture) continue;
      pass.setDepthTexture(depth);
      if (reversed) conventionalDepth(pass);
    }
    this.columns.setSize(this.volume.width, this.volume.height);
    // Contact light draws its actor mask as it updates. Clear the output after
    // that, or the cleared pixels make a trip to memory and back.
    for (const pass of [this.graded, this.plain]) {
      (pass as unknown as { scene: THREE.Scene }).scene.onBeforeRender = r => r.clear(true, false, false);
    }
  }

  // The moon and separate palettes by direction stay with the older passes.
  get usable() {
    return this.airTable.usable && this.clouds.uniforms.get('skyHazeMix')!.value === 1;
  }

  resize(width: number, height: number) {
    const w = Math.ceil(width / 2), h = Math.ceil(height / 2);
    this.deckTarget.setSize(w, 2 * h);
    this.halfSize.value.set(w, h);
    this.deckPass.setSize(w, h);
    this.graded.setSize(width, height);
    this.plain.setSize(width, height);
    this.develop.setSize(width, height);
  }

  /** Turns the resolved world into the picture the brushes start from. Without
   * `tone` it stays in scene light, for the bloom or the blurred haze. */
  render(renderer: THREE.WebGLRenderer, world: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget,
    { scene, wisps, layer, tone, toScreen, dt }: { scene: THREE.Scene; wisps: Pass & { sizeOverride?: THREE.Vector2 }; layer: number; tone: boolean; toScreen: boolean; dt: number }) {
    for (const pass of this.passes) pass.mainCamera = this.camera;
    this.airTable.prepare(renderer, world, dt);
    // The volume reads the sunlight on its own grid, a little finer so the
    // edge of a shaft keeps its place as the view turns.
    this.sunlight.setGrid(1.5 * FINE * WIDTH, 1.5 * FINE * HEIGHT);
    this.sunlight.prepare(renderer);
    const draw = (pass: EffectPass, input: THREE.WebGLRenderTarget, target: THREE.WebGLRenderTarget) => {
      renderer.setRenderTarget(target);
      renderer.clear(true, false, false);
      pass.render(renderer, input, target, dt);
    };
    draw(this.columns, world, this.volume);
    const colour = renderer.getClearColor(this.colour), alpha = renderer.getClearAlpha();
    const { x: w, y: h } = this.halfSize.value;
    this.deckTarget.viewport.set(0, h, w, h);
    renderer.setClearColor(0, 0);
    draw(this.deckPass, world, this.deckTarget);
    renderer.setClearColor(colour, alpha);
    this.deckTarget.viewport.set(0, 0, w, h);
    this.wispsOn.value = false;
    if (wisps.enabled) {
      if (this.frame++ % 90 === 0) keepCoverage(scene, layer);
      const before = renderer.info.render.calls;
      wisps.sizeOverride = this.halfSize.value;
      wisps.render(renderer, this.deckTarget, this.deckTarget);
      wisps.sizeOverride = undefined;
      this.wispsOn.value = renderer.info.render.calls !== before || renderer.info.autoReset;
    }
    const pass = tone ? this.graded : this.plain;
    pass.renderToScreen = toScreen;
    pass.render(renderer, world, output, dt);
  }

  dispose() {
    for (const pass of this.passes) pass.dispose();
    this.volume.dispose();
    this.deckTarget.dispose();
  }
}
