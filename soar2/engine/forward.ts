import * as THREE from 'three';
import { BlendFunction, EffectPass, SMAAEffect, type Pass } from 'postprocessing';
import type { FrameSettings } from '../../soar/src/frameSettings';
import type { CloudHaze } from '../../soar/src/cloudHaze';
import { bindSunFilter, rebuildSurfaces, SHADOW_UNIFORMS, surfaceShadows } from '../../soar/src/shadowColour';
import { HazeBlur } from '../../soar/src/haze';
import { conventionalDepth, PaintEffect, RasterScene, SEE_THROUGH_LAYER } from '../../soar/src/takram';
import { AirTable } from './airTable';
import { ContactLight } from './contact';
import { CLOUD_BEAM_GLSL, CloudLight, sunVolumeDefine } from './cloudLight';
import { onOptimization, optimized } from '../../soar/src/optimizations';
import { CloudVolume } from './clouds';
import { SimpleClouds } from './simple/clouds';
import { SimplePicture } from './simple/picture';
import { cloudDabs } from './cloudDabs';
import { Concrete } from './concrete';
import { SkyEnvironment } from './sky';
import { SkyField } from './skyField';
import { EDGE_BLEND_GLSL } from './edgeBlend';
import { EnvironmentLighting } from './lighting';
import type { Look } from '../../soar/src/looks';
import { AirVolume, SkyRays } from './skyRays';
import { Sunlight } from './sunlight';
import { CastBounds } from './castBounds';
import { SURFACE_LIGHT_GLSL } from './surfaceLight';
import { FrameTargets, fresh } from './targets';
import { WallPrepass } from './wallPrepass';
import { drawRoofShadow } from './roofShadow';
import { StrokeField } from './strokes';
import { roundPass, upscalePass } from './upscale';
import { SceneDetail } from './sceneDetail';
import { EDGE_UNIFORMS } from '../../soar/src/city';
import { paintWind } from './wind';
import { paintCharcoalSurfaces } from './fibres';
import { FeyDetail } from './feyDetail';
import { FinishEffect } from './finish';

/** Forward HDR renderer. Three handles visibility, sorting, instancing,
 * skinned meshes, the light probe and the two directional shadow maps.
 * There is no second copy of the world for a ray tracer or probe grid. */
export class ForwardRenderer extends RasterScene {
  override get naturalLight() { return true; }
  protected override cloudShape() {
    const { data, size } = cloudDabs();
    const texture = new THREE.Data3DTexture(data, size, size, size);
    texture.name = 'Soar2 · cloud dabs';
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
    texture.needsUpdate = true;
    return texture;
  }

  private readonly environment = new SkyEnvironment(this.lowExtinction, this.highExtinction);
  private readonly lighting = new EnvironmentLighting();
  private figure?: FeyDetail;

  private readonly castBounds = new CastBounds();
  private casters: readonly THREE.Object3D[] = [];
  override playerShadow(roots: THREE.Object3D[]) {
    this.casters = roots;
    super.playerShadow(roots);
  }

  override batchPlayerShadow(root: THREE.Object3D) {
    this.figure = new FeyDetail(root);
    // The shadow texel is almost 8 mm wide. Keep one fixed index set
    // in the merged caster, independent of camera distance and zoom.
    this.figure.setChase(true);
    try {
      super.batchPlayerShadow(root);
    } finally {
      this.figure.setChase(false);
    }
  }

  override setLightColours(look: Look) {
    this.lighting.set(look);
    this.surfaceShadowLift.value = look.shadowLift;
    this.shadowSkyRange.value.set(look.shadowSkyNear, look.shadowSkyFar, look.shadowFadeStart, look.shadowFadeEnd);
    this.environment.setPalette(look);
    this.air.setPalette(look);
    this.clouds.uniforms.get('atmosphereTint')!.value.copy(this.lighting.tint);
  }

  protected override lightSky(probe: THREE.SphericalHarmonics3) {
    this.environment.update(this.renderer, this.camera, this.aerial, this.sunDir);
    this.environment.apply(probe);
  }

  // Extra path through the haze above the cloud layer, in vertical
  // optical depths. Attenuate the beam before computing deck bounce,
  // exposure or scattering. The view direction never enters this step.
  protected override filterSun(beam: THREE.Color) {
    const elevation = this.sunDir.y / this.sunDir.length();
    const haze = this.clouds.uniforms.get('hazeBeta')!.value;
    const path = Math.min(1.2, haze * 7500) * Math.max(0, 1 / Math.max(0.31, elevation) - 1);
    beam.r *= Math.exp(-0.024 * path);
    beam.g *= Math.exp(-0.128 * path);
    beam.b *= Math.exp(-0.29 * path);
  }

  private sunPower(elevation: number) {
    return this.sunIntensity * THREE.MathUtils.smoothstep(elevation, -0.012, 0.035);
  }

  private readonly surfaceShadowLift = new THREE.Uniform(0);
  private readonly shadowSkyRange = new THREE.Uniform(new THREE.Vector4());
  private readonly deckBeam = new THREE.Color();
  protected override seaIrradiance(beam: THREE.Color, up: number) {
    // The automatic probe should not reflect white sunlight from the deck
    // when the beam is tinted or off. Leave the exposure reference alone.
    const incident = this.lighting.filterBeam(this.deckBeam.copy(beam)).multiplyScalar(this.sunPower(up));
    return super.seaIrradiance(incident, up);
  }

  protected override illuminate(sun: THREE.DirectionalLight, sky: THREE.LightProbe, elevation: number) {
    sun.intensity = this.sunPower(elevation);
    // Restore the softer daylight fill on walls and in cloud shadows.
    // Leave the twilight contribution independent of daytime exposure.
    sky.sh.scale(0.80 + 0.38 * this.lightSoftness + 0.16 * THREE.MathUtils.smoothstep(elevation, 0.06, 0.26));
    const afterglow = this.twilight(sky, elevation);
    this.lighting.apply(sun.color, sky.sh, this.groundIrradiance + afterglow, this.environment.distribution);
    this.lighting.shape(sun, sky.sh, this.sunDir, elevation);
    // A little more diffuse return after metering, including at dusk.
    // Preserve the preset's sky colour, beam and actual caster coverage.
    sky.sh.scale(1.13);
  }

  protected override surfaceLight(sun: THREE.DirectionalLight, sky: THREE.LightProbe, elevation: number) {
    // Air and clouds have already sampled the incident light. Only the
    // surfaces and their contact shadows receive the local diffuse return.
    this.lighting.scatterDaylight(sun, sky.sh, elevation);
    this.lighting.bounceSunlight(sun, sky.sh, this.sunDir);
    this.contact.setLight(sun, sky);
  }

  private twilight(sky: THREE.LightProbe, elevation: number) {
    // In twilight the visible horizon and cloud deck still emit light
    // after the solar disc sets. Integrate them as two diffuse hemispheres
    // in the probe, in the same scene-linear units as the sky backdrop.
    const twilight = 1 - THREE.MathUtils.smoothstep(elevation, -0.045, 0.075);
    const scatter = this.clouds.uniforms.get('skyScatter')!.value as THREE.Vector3;
    scatter.setScalar(0);
    if (twilight <= 0) return 0;
    const deep = this.clouds.toon.ramp[0];
    const deck = this.clouds.toon.ramp[1];
    scatter.set(deck.r, deck.g, deck.b).multiplyScalar(0.82 * twilight);
    const upper = this.dome.copy(deep).lerp(deck, 0.55).multiplyScalar(this.skyLightScale * twilight);
    const lower = this.deck.copy(deck).multiplyScalar(0.56 * twilight);
    const [constant, vertical] = sky.sh.coefficients;
    constant.x += 1.7725 * (upper.r + lower.r);
    constant.y += 1.7725 * (upper.g + lower.g);
    constant.z += 1.7725 * (upper.b + lower.b);
    vertical.x += 1.535 * (upper.r - lower.r);
    vertical.y += 1.535 * (upper.g - lower.g);
    vertical.z += 1.535 * (upper.b - lower.b);
    // The manual ambient modes supply their own colour. Retain the
    // irradiance of the glowing sky when the sun drops below the horizon.
    return Math.PI * (0.2126 * upper.r + 0.7152 * upper.g + 0.0722 * upper.b);
  }
  private readonly dome = new THREE.Color();
  private readonly deck = new THREE.Color();

  readonly concrete = new Concrete();
  /** The city's opaque walls, for a depth pass before they are shaded. */
  walls: readonly THREE.InstancedMesh[] = [];
  private readonly prepass = new WallPrepass(this.scene);
  private readonly nearWalls = new WallPrepass();
  roofShadowBounds: THREE.Box3 | undefined = undefined;
  private readonly targets = new FrameTargets(!!this.worldCamera,
    this.renderer.extensions.has('WEBGL_multisampled_render_to_texture'));
  protected get worldTarget() { return this.targets.world; }
  private readonly highlights = new THREE.Uniform(false);
  get luminous() { return this.highlights.value; }
  set luminous(on: boolean) { this.highlights.value = on; }

  private readonly canopy = new CloudLight(this.clouds, this.lighting.directionality);
  // Wisps receive the same narrow beam as the shafts in the surrounding air.
  readonly wispSun = { glsl: CLOUD_BEAM_GLSL, uniforms: this.canopy.visibility };
  private readonly volume = new CloudVolume(this.clouds, this.canopy);
  private readonly simpleVolume = new SimpleClouds(this.clouds, this.canopy);
  readonly paint = new PaintEffect(this.clouds, true, EDGE_BLEND_GLSL);
  private readonly smaa = new SMAAEffect();
  readonly skyField = new SkyField();
  private readonly contact = new ContactLight(this.camera, this.ao, this.clouds, this.highlights, this.cloudShadows, this.canopy, this.skyField);
  private readonly illumination = new EffectPass(this.camera, this.contact, this.aerial);
  private readonly airTable = new AirTable(this.aerial, this.camera, this.clouds.uniforms.get('sunWorld')!);
  private readonly tableIllumination = new EffectPass(this.camera, this.contact, this.airTable);
  private readonly sky = new EffectPass(this.camera, this.clouds);
  private readonly skyRays = new SkyRays(this.camera, this.clouds);
  private readonly airVolume = new AirVolume(this.camera, this.clouds);
  private readonly distantViewCutoff = new THREE.Uniform(1);
  private readonly horizontal = new EffectPass(this.camera, new HazeBlur(true, this.hazeRatio));
  private readonly vertical = new EffectPass(this.camera, new HazeBlur(false, this.hazeRatio));
  private readonly air = new Sunlight(this.clouds, this.highlights, this.canopy);
  private readonly shafts = new EffectPass(this.camera, this.air);
  private readonly glow = new EffectPass(this.camera, this.bloom, this.tone);
  private readonly grade = new EffectPass(this.camera, this.air, this.tone);
  private readonly picture: SimplePicture;
  private readonly brush = new EffectPass(this.camera, this.paint);
  private readonly finishing = new FinishEffect(this.paint);
  private readonly finishPass = new EffectPass(this.camera, this.finishing);
  private readonly dabs = new StrokeField(this.camera, this.clouds, this.targets.depth, this.cloudShadows, this.canopy);
  private readonly smooth = new EffectPass(this.camera, this.smaa);
  private readonly upscale = upscalePass();
  private readonly upscaleShort = upscalePass(true);
  private readonly round = roundPass();
  /** Lay the strokes at the scene's size too, leaving only the paint filter at the canvas size. */
  lowStrokes = new URLSearchParams(location.search).get('strokes') === 'scene';
  private readonly sceneDetail = new SceneDetail(this.renderer);
  /** Everything up to the tone curve. The brush work after it stays at the canvas size. */
  private readonly sceneEffects = [this.illumination, this.tableIllumination, this.sky,
    this.horizontal, this.vertical, this.shafts, this.glow, this.grade];
  private readonly postEffects = [this.horizontal, this.vertical, this.shafts, this.glow, this.grade, this.brush, this.smooth];
  private readonly effects = [this.illumination, this.tableIllumination, this.sky, ...this.postEffects, this.finishPass];

  private multisampleEffects = false;
  private penumbrae = false;
  private adaptiveShafts = false;
  private radius = 0;
  private from = 40;

  constructor(...args: ConstructorParameters<typeof RasterScene>) {
    super(...args);
    // A shadow arriving through several layers of cloud can change an
    // entire fold at once. Limit the advance through the 1 km penumbra
    // while keeping the same page requests and final shadow distance.
    this.cityShadow.revealStep = 80;
    // Use one world palette. Only lighting, scattering and reflections
    // should respond to the angle between the view and the sun.
    this.painted.singlePalette.value = true;
    this.paint.uniforms.get('paintTravel')!.value = this.dabs.travel;
    this.aerial.defines.set('SOAR_SUN_COVERAGE', '1');
    this.tone.defines.set('SOFT_GAMUT', '1');
    bindSunFilter({ get glsl() { return sunVolumeDefine() + SURFACE_LIGHT_GLSL; }, uniforms: {
      ...this.canopy.visibility, soleLines: this.contact.uniforms.get('soleLines')!,
    } });
    onOptimization(key => { if (key === 'sunVolume') rebuildSurfaces(this.scene, { SUN_VOLUME_KEY: +optimized(key) }); });
    onOptimization(key => { if (key === 'sceneScale' || key === 'shortPaint') { this.resize(); this.dabs.invalidate(); } });
    this.clouds.uniforms.set('surfaceShadowLift', this.surfaceShadowLift);
    this.clouds.uniforms.set('shadowSkyRange', this.shadowSkyRange);
    this.clouds.uniforms.set('tSkyView', this.environment.texture);
    this.clouds.uniforms.set('skyAzimuth', this.environment.azimuth);
    this.clouds.uniforms.set('distantViewCutoff', this.distantViewCutoff);
    const chooseVolume = () => {
      const simple = optimized('simplePicture');
      this.clouds.setVolume(simple ? this.simpleVolume : this.volume, new URLSearchParams(location.search).get('mist') !== 'march');
      this.clouds.skylineScale = simple ? 0.5 : 1;
    };
    chooseVolume();
    this.simpleVolume.nearWalls = () => {
      if (!optimized('hiddenClouds')) return;
      this.nearWalls.update(this.walls, true);
      return { walls: this.nearWalls.group, camera: this.camera };
    };
    onOptimization(key => {
      if (key !== 'simplePicture') return;
      chooseVolume();
      this.resize();
    });
    this.clouds.uniforms.set('tAirLight', this.air.uniforms.get('tSunlight')!);
    this.clouds.uniforms.set('tAirLoss', this.air.uniforms.get('tExtinction')!);
    this.renderer.autoClear = false;
    this.smaa.blendMode.blendFunction = BlendFunction.NORMAL;
    // SMAA clears its edges itself, but not the weights it writes next.
    const { weightsPass } = this.smaa as unknown as { weightsPass: Pass };
    const weigh = weightsPass.render;
    weightsPass.render = (r, edges, weights) => {
      if (weights) fresh(r, weights);
      weigh.call(weightsPass, r, edges, weights);
    };
    this.setBloom(false);
    this.brush.enabled = false;
    // Contact light draws its actor mask as it updates. Clear the output after
    // that, or the cleared pixels make a trip to memory and back.
    for (const pass of [this.illumination, this.tableIllumination]) {
      const { scene } = pass as unknown as { scene: THREE.Scene };
      scene.onBeforeRender = r => { if (optimized('freshTargets')) r.clear(true, false, false); };
    }
    for (const pass of this.effects) {
      pass.initialize(this.renderer, true, THREE.HalfFloatType);
      if (pass.needsDepthTexture) {
        pass.setDepthTexture(this.targets.depth);
        if (this.worldCamera) conventionalDepth(pass);
      }
    }
    this.skyRays.pass.initialize(this.renderer, true, THREE.HalfFloatType);
    this.airVolume.pass.initialize(this.renderer, true, THREE.HalfFloatType);
    // The uniforms above have to be in place, since it shares them.
    this.picture = new SimplePicture(this.camera, this.clouds, this.airTable, this.air, this.simpleVolume, this.contact, this.tone);
    this.picture.initialize(this.renderer, this.targets.depth, !!this.worldCamera);
    this.edges.setDepthTexture(this.targets.depth);
    this.wisps.setDepthTexture(this.targets.depth);
  }

  override prepareShaders(roots: readonly THREE.Object3D[], layer = 0) {
    for (const root of roots) paintCharcoalSurfaces(root);
    super.prepareShaders(roots, layer);
  }

  override prepareActors(...roots: THREE.Object3D[]) {
    for (const root of roots) {
      paintCharcoalSurfaces(root);
      paintWind(root, this.clouds);
    }
    super.prepareActors(...roots);
  }

  /** Plain Lambert scenery, such as the movement park, also receives the
   * moving character shadow. Leave authored materials and cutouts alone. */
  prepareScenery(root: THREE.Object3D) {
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh) || !object.receiveShadow) return;
      const material = object.material;
      if (material instanceof THREE.MeshLambertMaterial && !material.transparent &&
          material.onBeforeCompile === THREE.Material.prototype.onBeforeCompile) {
        material.onBeforeCompile = surfaceShadows;
        material.needsUpdate = true;
      }
    });
  }

  setFrameSettings({ quality, nativeClouds, nearCloudRange, multisampleEffects, adaptive }: FrameSettings) {
    this.concrete.setQuality(quality);
    this.penumbrae = quality.wallRelief;
    this.dabs.detailed = quality.richPaint;
    this.dabs.invalidate();
    this.clouds.sharp = nativeClouds;
    this.volume.setQuality(quality);
    this.simpleVolume.setQuality(quality);
    this.clouds.setQuality(quality, nearCloudRange);
    this.paint.setPerformanceMode(!quality.richPaint);
    this.multisampleEffects = multisampleEffects;
    this.smooth.enabled = quality.smaa;
    const adaptiveShafts = adaptive && !quality.perPixelAir && !quality.richPaint;
    if (adaptiveShafts !== this.adaptiveShafts) {
      this.adaptiveShafts = adaptiveShafts;
      const { x, y } = this.renderer.getDrawingBufferSize(this.size);
      this.air.resizeShafts(x, y, this.renderer.getPixelRatio(), adaptiveShafts);
    }
  }

  setBloom(on: boolean) {
    // Resolve air and display colour in one pass unless the bloom pyramid
    // needs the complete HDR image, including the scattered sunlight.
    this.shafts.enabled = this.glow.enabled = on;
    this.grade.enabled = !on;
  }

  override setCloudHaze(look: CloudHaze) {
    super.setCloudHaze(look);
    // The volume now includes the low-density outskirts of the bank.
    // Reserve the extra layer for suspended mist above those droplets.
    const layer = this.clouds.uniforms.get('cloudHazeLayer')!.value as THREE.Vector4;
    layer.x *= 0.23;
    layer.y *= 0.23;
  }

  setPaint(radius: number, from: number) {
    if (radius !== this.radius || from !== this.from) this.dabs.invalidate();
    this.radius = radius;
    this.from = from;
    this.brush.enabled = radius > 0.05;
    this.paint.set(radius * this.renderer.getPixelRatio(), from);
  }

  /** The scene's pixels per canvas pixel, each way. */
  private sceneRatio = 1;
  private fraction = Number(new URLSearchParams(location.search).get('scene')) || 0.6;
  get sceneFraction() { return this.fraction; }
  set sceneFraction(fraction: number) { this.fraction = fraction; this.resize(); }

  // The clouds fill their maps before the world is drawn. Both of them and
  // the composite measure their brush reach in the scene's own pixels.
  override render(dt: number) {
    const ratio = this.clouds.uniforms.get('olRatio')!, canvas = ratio.value;
    this.canvasRatio = canvas;
    ratio.value = canvas * this.sceneRatio;
    try { super.render(dt); } finally { ratio.value = canvas; }
  }
  private canvasRatio = 1;

  private readonly size = new THREE.Vector2();
  protected resize() {
    const { x, y } = this.renderer.getDrawingBufferSize(this.size);
    // Never fewer than one scene pixel for each page pixel: a display or a
    // pacing step that already draws that few has no detail to spare.
    const density = this.renderer.getPixelRatio();
    const scale = optimized('sceneScale') ? Math.min(1, Math.max(this.fraction, 1 / density)) : 1;
    const w = Math.round(x * scale), h = Math.round(y * scale);
    this.sceneRatio = h / y;
    this.contact.uniforms.get('sceneRatio')!.value = this.sceneRatio;
    this.targets.short = optimized('shortPaint') && !this.lowStrokes;
    this.targets.resize(x, y, w, h);
    this.air.resizeShafts(x, y, this.renderer.getPixelRatio(), this.adaptiveShafts);
    for (const pass of this.effects) pass.setSize(x, y);
    if (w !== x || h !== y) for (const pass of this.sceneEffects) pass.setSize(w, h);
    this.picture.resize(w, h);
    this.skyRays.resize(x, y, this.renderer.getPixelRatio());
    this.smaa.blendMode.opacity.value = 0.25 * Math.min(1, this.renderer.getPixelRatio());
    this.setPaint(this.radius, this.from);
  }

  protected updateCamera() {
    for (const pass of this.effects) pass.mainCamera = this.camera;
    this.skyRays.pass.mainCamera = this.camera;
    this.airVolume.pass.mainCamera = this.camera;
  }

  /** Contact light, air, sky and clouds over the world, still in scene light. */
  private composite(r: THREE.WebGLRenderer, dt: number) {
    const { a: canvas, world } = this.targets, [a, b] = this.targets.scene;
    // Contact light and air see the opaque depth. The cloud composite needs
    // the lit scene, then translucent geometry tests both cloud and world depth.
    if (optimized('airTable') && this.airTable.usable) {
      this.airTable.prepare(r, world, dt);
      this.tableIllumination.render(r, world, a, dt);
    } else this.illumination.render(r, world, a, dt);
    const input = this.multisampleEffects && !optimized('singleSampleEffects') ? world : b;
    this.air.resizeShafts(canvas.width, canvas.height, r.getPixelRatio(), this.adaptiveShafts);
    this.air.prepare(r);
    if (optimized('skyRays')) this.skyRays.render(r, a, dt);
    if (optimized('airVolume')) this.airVolume.render(r, a, dt);
    if (input !== world) fresh(r, input);
    this.sky.render(r, a, input, dt);
    if (this.wisps.enabled) this.wisps.render(r, input);
    return input;
  }

  protected draw(dt: number) {
    const r = this.renderer, { a: canvas, world } = this.targets, [a, b] = this.targets.scene;
    const small = a !== canvas;
    this.sceneDetail.set(this.sceneRatio);
    if (small) {
      this.hazeRatio.value *= this.sceneRatio;
      EDGE_UNIFORMS.resolution.value.set(world.width, world.height);
      EDGE_UNIFORMS.ratio.value *= this.sceneRatio;
    }
    this.figure?.update(this.camera, canvas.height, this.dabs.detailed);
    // The atlas, surface material and contact pass share this frame's pose.
    this.figure?.writeSoles(this.contact.soles);
    this.figure?.writeRider(this.contact.rider);
    this.skyField.enabled = optimized('tracedSky');
    this.skyField.update(this.camera.position);
    this.castBounds.update(this.casters, SHADOW_UNIFORMS.shadowExits.value = optimized('shadowExits'));
    this.concrete.nearRelief.value = optimized('nearRelief');
    SHADOW_UNIFORMS.sunSoftness.value = this.penumbrae && optimized('softSun') ? 1 : 0;
    const region = this.roofShadowBounds, sun = this.clouds.shadowLight;
    this.roofShadowBounds = undefined;
    const camera = this.worldCamera ?? this.camera;
    this.prepass.update(this.walls, optimized('wallPrepass'));
    if (region && sun?.castShadow && r.shadowMap.enabled && r.shadowMap.type !== THREE.VSMShadowMap) {
      drawRoofShadow(sun.shadow, region, () => this.targets.drawWorld(r, this.scene, camera));
    } else this.targets.drawWorld(r, this.scene, camera);

    // Read the opaque plant batches now. Drawing wisps later reuses
    // the same scene and replaces its render list with another layer.
    if (this.brush.enabled) this.dabs.capturePlants(r, this.scene, canvas);

    const simple = optimized('simplePicture') && this.picture.usable;
    let input = b;
    this.distantViewCutoff.value = optimized('skipHiddenScenery') ? 0.995 : 1;
    if (!simple) input = this.composite(r, dt);

    // Only the final enabled pass converts to display colour. Once the
    // particles are drawn, no fullscreen pass needs multisampling.
    this.horizontal.enabled = this.vertical.enabled = this.clouds.haze.uniforms.hazeHasBlur.value;
    const folded = this.brush.enabled && this.smooth.enabled && optimized('foldedSmaa');
    this.paint.setEdgeBlend(folded ? this.smaa.blendMode.opacity.value : 0);
    const last = this.smooth.enabled && !folded ? this.smooth : this.brush.enabled ? this.brush : this.glow.enabled ? this.glow : this.grade;
    const blurred = this.horizontal.enabled;
    // The air and the shafts come before the contact light that does this.
    if (simple) {
      this.cloudShadows.bindCityMaps(r);
      // With the tone curve in, 32 bits are enough.
      if (this.targets.toned && this.grade.enabled && !blurred) input = this.targets.toned[0];
      this.picture.render(r, world, input, {
        scene: this.scene, wisps: this.wisps, layer: SEE_THROUGH_LAYER, tone: this.grade.enabled && !blurred,
        toScreen: last === this.grade && !small && !blurred, dt,
      });
    }
    let raised = !small;
    const raise = (toScreen: boolean) => {
      const output = this.targets.a;
      if (!toScreen) fresh(r, output);
      this.upscale.renderToScreen = toScreen;
      this.upscale.render(r, input, output);
      raised = true;
      input = output;
    };
    const smoothSteps = () => {
      const toned = this.targets.toned;
      const rounded = toned ? toned[input === toned[1] ? 0 : 1] : input === a ? b : a;
      fresh(r, rounded);
      this.round.render(r, input, rounded);
      input = rounded;
    };
    const short = !!this.targets.toned;
    let roots = false;
    for (const pass of this.postEffects) {
      // The short pass has already laid in the shafts and the tone curve.
      if (simple && (pass === this.shafts || pass === this.grade && !blurred)) continue;
      if (!pass.enabled || folded && pass === this.smooth) continue;
      if (!raised && (pass === this.brush || pass === this.smooth)) {
        smoothSteps();
        if (short && pass === this.brush) {
          // Lay the strokes over the enlarged scene before it leaves tile memory.
          const canvas = this.targets.a, paint = this.targets.b;
          const cover = () => {
            fresh(r, canvas);
            this.upscaleShort.render(r, input, canvas);
          };
          raised = roots = this.dabs.render(r, canvas, paint, this.targets.history, input, cover);
          if (roots) {
            this.paint.uniforms.get('paintGuide')!.value = this.dabs.guide;
            this.targets.remember(paint);
            input = paint;
          }
        }
        if (!raised && (!this.lowStrokes || pass === this.smooth)) raise(false);
      }
      let [a, b] = raised ? [this.targets.a, this.targets.b] : this.targets.scene;
      // Both tone paths have resolved to a single-sample target by now.
      if (pass === this.brush && !roots) {
        const paint = input === a ? b : a;
        const painted = this.dabs.render(r, input, paint, this.targets.history);
        this.paint.uniforms.get('paintGuide')!.value = painted ? this.dabs.guide : null;
        if (painted) {
          this.targets.remember(paint);
          input = paint;
        }
        if (!raised) { raise(false); a = this.targets.a; b = this.targets.b; }
      }
      if (roots && pass === this.brush) this.finishing.follow(this.paint);
      const step = simple && pass === this.grade ? this.picture.develop : roots && pass === this.brush ? this.finishPass : pass;
      step.renderToScreen = pass === last && raised;
      if (pass === this.brush) this.clouds.uniforms.get('olRatio')!.value = this.canvasRatio;
      const output = input === a ? b : a;
      // SMAA binds its own targets first, and the canvas starts out clear.
      if (!step.renderToScreen) fresh(r, output);
      step.render(r, input, output, dt);
      input = output;
    }
    if (!raised) {
      smoothSteps();
      raise(true);
    }
  }
}
