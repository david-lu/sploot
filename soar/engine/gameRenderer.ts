import { FrameTextures } from '../src/gpu/frameTextures';
import * as THREE from 'three';
import { BRUSHWORK } from '../src/brushstroke';
import { actorTile, positionSoldierCamera, soldierCamera } from '../src/actorShadows';
import { CityShadowScene } from '../src/cityShadow';
import { restoreCityDepth, readCityDepth, tileTop } from '../src/gpu/cityShadow';
import { SATURATION } from '../src/city';
import type { BuildingPaint } from '../src/plaster';
import { SHADOW_UNIFORMS as shade } from '../src/shadowColour';
import { Lighting } from '../src/takram';
import type { CloudBake } from '../src/cloudBake';
import { SEA_BASE, SEA_SIZE, type Cloud } from '../src/world';
import { SEA_RELIEF } from '../src/puffs';
import { QUALITY_PRESETS } from '../src/quality';
import { cloudDetailScale, resolveFrameSettings, type FrameSettings } from '../src/frameSettings';
import { shadowSize } from '../src/mobile';
import { LightField } from './field';
import type { Model } from './instances';
import medium from './medium.wgsl?raw';
import field from './field.wgsl?raw';
import trace from './trace.wgsl?raw';
import { GpuRenderer, buffer } from './device';
import { Horizon } from '../src/gpu/horizon';
import ridge from '../src/gpu/horizon.wgsl?raw';
import distantPaint from '../src/gpu/distantPaint.wgsl?raw';
import { Clouds } from '../src/gpu/clouds';
import { SceneDraw } from '../src/gpu/scene';
import frame from '../src/gpu/frame.wgsl?raw';
import airSource from '../src/gpu/air.wgsl?raw';
import { SHADOW_BLEND } from '../src/shadowTiles';
import composite from '../src/gpu/composite.wgsl?raw';
import cloud from '../src/gpu/cloud.wgsl?raw';
import materials from '../src/gpu/materials.wgsl?raw';
import mesh from '../src/gpu/mesh.wgsl?raw';
import { SHADE_RESPONSE_WGSL } from '../src/shadeResponse';
import { DECK_CURVE_SCALE } from '../src/cloudvol';
import pencil from '../src/gpu/pencil.wgsl?raw';
import schools from '../src/gpu/schools.wgsl?raw';
import type { SchoolLight } from '../src/fishLight';
import { Finish } from '../src/gpu/finish';
import { VOLUMETRIC_MAX_BLUR } from '../../src/volumetric';

function targets(
  device: GPUDevice,
  textures: FrameTextures,
  width: number,
  height: number,
  cloudWidth: number,
  cloudHeight: number,
  fogLayout: GPUBindGroupLayout,
  display: Finish,
  cloudDraw: Clouds,
  sceneDraw: SceneDraw,
  fast: boolean
) {
  textures.begin(width, height, cloudWidth, cloudHeight);
  const render = GPUTextureUsage.RENDER_ATTACHMENT,
    sample = GPUTextureUsage.TEXTURE_BINDING;
  const colour = textures.take(device, width, height, 'rgba16float', render, 4);
  const depth = textures.take(device, width, height, 'depth32float', render | sample, 4);
  const hdr = textures.take(device, width, height, 'rgba16float', render | sample);
  const ridge = textures.take(device, width, height, 'rgba16float', render, 4);
  const pencilDepth = textures.take(device, width, height, 'depth32float', render);
  const ridgeDepth = textures.take(device, width, height, 'depth24plus', render, 4);
  const skyline = textures.take(device, width, height, 'rgba16float', render | sample);
  const layer = skyline.createView();
  const opaque = textures.take(device, width, height, 'rgba16float', render | sample);
  const surface = opaque.createView();
  const depthView = depth.createView();
  const shared = cloudWidth === width && cloudHeight === height
    ? { colour: colour.createView(), data: ridge.createView() }
    : undefined;
  const cloud = cloudDraw.targets(textures, cloudWidth, cloudHeight, shared, surface, depthView, fast);
  sceneDraw.outpostDabs = cloud.dabs;
  // One slot for two successive passes keeps both within the WebGPU
  // baseline limit of 16 sampled fragment textures.
  const backdrop = (volume: GPUTextureView) =>
    device.createBindGroup({
      layout: fogLayout,
      entries: [
        { binding: 2, resource: layer },
        { binding: 3, resource: cloud.dist },
        { binding: 4, resource: volume },
      ],
    });
  const post = display.targets(textures, width, height, hdr.createView(), surface, depthView, cloud.pigment, cloud.unpainted);
  textures.end();
  return {
    width,
    height,
    fast,
    backdrop: backdrop(cloudDraw.airVolume),
    world: backdrop(cloudDraw.sunVolume),
    post,
    surface,
    cloud,
    visibility: sceneDraw.visibility(depthView, cloud.close, cloud.dist, cloudDraw.sunVolume),
    ridge: ridge.createView(),
    ridgeDepth: ridgeDepth.createView(),
    layer,
    colour: colour.createView(),
    depth: depthView,
    pencilDepth: pencilDepth.createView(),
    hdr: hdr.createView(),
  };
}

function shadowTexture(device: GPUDevice, size: number, layers: number) {
  return device.createTexture({
    size: [size, size, layers],
    format: 'depth24plus',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
  });
}

export class GameRenderer extends Lighting {
  readonly wisps = {
    uniforms: {
      tSceneDepth: { value: null as THREE.Texture | null },
      tCloudDist: { value: null as THREE.Texture | null },
      tCloudNear: { value: null as THREE.Texture | null },
      uRes: { value: new THREE.Vector2() },
      uProjInv: { value: new THREE.Matrix4() },
    },
  };
  readonly edges = { enabled: false, uniforms: this.wisps.uniforms };
  private readonly device: GPUDevice;
  private readonly sceneDraw: SceneDraw;
  private readonly horizon: Horizon;
  private readonly cloudDraw: Clouds;
  readonly finish: Finish;
  private readonly frameBuffer: GPUBuffer;
  readonly transport: LightField;
  luminous = false;
  private frameGroup: GPUBindGroup;
  private readonly cloudBuffer: GPUBuffer;
  private cloudGroup: GPUBindGroup;
  private readonly input: GPUBindGroupLayout;
  private readonly shadows: GPUTextureView[];
  readonly cityShadow = new CityShadowScene();
  private readonly actor = new THREE.OrthographicCamera(-4, 4, 4, -4, 37, 190);
  private readonly soldiers = soldierCamera();
  private readonly focus = new THREE.Vector3();
  private playerOn = false;
  private soldiersOn = false;
  private soldierMask = 0;
  private readonly player = new THREE.Vector3();
  private readonly matrices = Array.from({ length: 7 }, () => new THREE.Matrix4());
  private readonly vp = new THREE.Matrix4();
  private readonly data = new Float32Array(1536);
  // The four resolved attachments live until the next paint or resize. The
  // shared multisample buffers are scratch and never read on a cache hit.
  private readonly paintedInputs = new Float32Array(this.data.length);
  private paintedField?: GPUBindGroup;
  private paintedTargets?: ReturnType<Clouds['targets']>;
  private cloudPaintMatches(targets: ReturnType<Clouds['targets']>, field: GPUBindGroup) {
    if (this.paintedTargets !== targets || this.paintedField !== field) return false;
    for (let i = 0; i < this.data.length; i++) if (this.data[i] !== this.paintedInputs[i]) return false;
    return true;
  }
  buildings?: BuildingPaint;
  rain?: Record<string, THREE.IUniform>;
  readonly frameTextures = new FrameTextures();
  private sized?: ReturnType<typeof targets>;
  time = 0;
  private settings = resolveFrameSettings({ quality: QUALITY_PRESETS.High }, 'webgpu');
  get quality() { return this.settings.quality; }
  private paintWidth = 0;
  private paintDistance = 0;
  private bloomOn = false;

  constructor(
    private renderer: GpuRenderer,
    private scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    sun: THREE.Vector3,
    base: string,
    clouds: readonly Cloud[] | CloudBake
  ) {
    super(camera, sun, base, clouds);
    const device = (this.device = renderer.device);
    const fragment = GPUShaderStage.FRAGMENT;
    const all = fragment | GPUShaderStage.VERTEX | GPUShaderStage.COMPUTE;
    const layout = (entries: GPUBindGroupLayoutEntry[]) => device.createBindGroupLayout({ entries });
    this.transport = new LightField(device);
    const uniform = this.transport.layout;
    this.frameBuffer = buffer(device, 'Lighting and view', this.data.byteLength, GPUBufferUsage.UNIFORM);
    this.frameGroup = this.transport.group(this.frameBuffer, true);
    this.cloudBuffer = buffer(device, 'Cloud view', this.data.byteLength, GPUBufferUsage.UNIFORM);
    this.cloudGroup = this.transport.group(this.cloudBuffer);
    const lighting = layout([
      { binding: 0, visibility: all, sampler: {} },
      { binding: 1, visibility: all, sampler: {} },
      { binding: 2, visibility: all, sampler: { type: 'comparison' } },
      { binding: 3, visibility: all, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
      { binding: 4, visibility: all, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
      { binding: 5, visibility: all, texture: { viewDimension: '3d' } },
      { binding: 6, visibility: all, texture: { viewDimension: '3d' } },
      { binding: 7, visibility: all, texture: {} },
    ]);
    this.input = layout([
      { binding: 2, visibility: fragment, texture: {} },
      { binding: 3, visibility: fragment, texture: {} },
      { binding: 4, visibility: fragment, texture: { viewDimension: '3d' } },
    ]);
    const air = `const cityBlend = ${SHADOW_BLEND.toFixed(1)};\n` + airSource;
    const city = shadowTexture(device, shadowSize, 3),
      actor = shadowTexture(device, actorTile, 4);
    this.shadows = [0, 1].map((baseArrayLayer) =>
      city.createView({ baseArrayLayer, arrayLayerCount: 1, dimension: '2d' })
    );
    for (let i = 0; i < 4; i++)
      this.shadows.push(actor.createView({ baseArrayLayer: i, arrayLayerCount: 1, dimension: '2d' }));
    this.shadows.push(city.createView({ baseArrayLayer: 2, arrayLayerCount: 1, dimension: '2d' }));
    const module = device.createShaderModule({
      label: 'Sky, air and surfaces',
      code: frame + medium + air + trace + field + cloud + composite + SHADE_RESPONSE_WGSL + materials + distantPaint + mesh + pencil + schools,
    });
    this.transport.prepare(module, lighting);
    this.sceneDraw = new SceneDraw(device, module, uniform, lighting, this.input);
    this.horizon = new Horizon(device, frame + medium + air + distantPaint + ridge, uniform, lighting, this.sceneDraw.plaster);
    this.cloudDraw = new Clouds(
      device,
      this.clouds,
      module,
      uniform,
      lighting,
      this.input,
      city.createView(),
      actor.createView()
    );
    this.finish = new Finish(device, uniform, renderer.format);
  }

  setRayScene(models: Model[], streams?: readonly THREE.InstancedMesh[]) {
    this.transport.setScene(models, streams);
    this.frameGroup = this.transport.group(this.frameBuffer, true);
    this.cloudGroup = this.transport.group(this.cloudBuffer);
  }

  set schoolLight(light: SchoolLight) {
    this.sceneDraw.setSchools(light);
  }

  setFrameSettings(settings: FrameSettings) {
    this.settings = settings;
    this.sceneDraw.setFrameSettings(settings);
    this.clouds.sharp = settings.nativeClouds;
    this.clouds.setQuality(settings.quality, settings.nearCloudRange);
  }
  setBloom(on: boolean) {
    this.bloomOn = on;
  }
  setPaint(radius: number, from: number) {
    this.paintWidth = radius;
    this.paintDistance = from;
  }
  prepareActors(...roots: THREE.Object3D[]) {
    this.sceneDraw.prepare(roots);
  }
  prepareShaders(roots: readonly THREE.Object3D[]) {
    this.sceneDraw.prepare(roots);
  }
  playerShadow(roots: THREE.Object3D[]) {
    this.sceneDraw.playerShadow(roots);
  }
  playerAt(x: number, y: number, z: number, on: boolean, soldiers = false) {
    this.playerOn = on;
    this.soldiersOn = on && soldiers;
    this.player.set(x, y, z);
    this.clouds.haze.setPlayerAltitude(y);
    this.clouds.uniforms.get('cloudHazePlayer')!.value.copy(this.player);
  }

  private shadowPasses(encoder: GPUCommandEncoder) {
    let upload: GPUBuffer | undefined;
    const wide = this.cloudShadows.cityWide!,
      near = this.cloudShadows.cityNear!;
    const baked = this.cityShadow.prepare(this.shadowDir, wide.castShadow && wide.shadow.intensity > 0, this.camera.position, shadowSize);
    this.soldierMask = 0;
    if (!wide.castShadow) return;
    if (this.playerOn) {
      this.actor.up.set(0, 1, 0);
      if (Math.abs(this.shadowDir.y) > 0.99) this.actor.up.set(0, 0, 1);
      this.actor.position.copy(this.player).addScaledVector(this.shadowDir, 40);
      this.actor.lookAt(this.player);
      this.actor.updateMatrixWorld();
    }
    if (this.soldiersOn) positionSoldierCamera(this.soldiers, this.focus, this.camera.position, this.shadowDir);
    // Two live city cascades, the player, three soldier cascades, then the
    // one page of the fixed city atlas when needed.
    for (let i = 0; i < this.matrices.length; i++) {
      let camera = this.actor;
      if (i < 2) {
        const light = i === 0 ? wide : near;
        if (!light.shadow.needsUpdate && !this.shadowsStale) continue;
        light.shadow.updateMatrices(light);
        light.shadow.needsUpdate = false;
        camera = light.shadow.camera;
      } else if (i === 6) {
        if (!baked) continue;
        camera = baked.camera;
      } else if (i === 2) {
        if (!this.playerOn) continue;
      } else {
        if (!this.soldiersOn) continue;
        camera = this.soldiers;
        camera.zoom = 5 ** (3 - i);
        camera.updateProjectionMatrix();
      }
      // bankVisibility samples the wide and baked city depth maps. Also
      // invalidate for the close city cascade, but never for moving actors.
      if (i < 2 || i === 6) this.paintedField = undefined;
      this.matrices[i].multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      if (i === 6 && baked) {
        const { tile, data, clear } = baked;
        const pass = encoder.beginRenderPass({
          label: data ? 'Restore city tile' : 'Bake city tile', colorAttachments: [],
          depthStencilAttachment: {
            view: this.shadows[i], depthLoadOp: clear ? 'clear' : 'load', depthClearValue: 1, depthStoreOp: 'store',
          },
        });
        if (tile) {
          pass.setScissorRect(tile.x, tileTop(tile), tile.size, tile.size);
          if (data) upload = restoreCityDepth(this.device, pass, tile, data);
          else {
            this.sceneDraw.collect(this.cityShadow.scene, camera, i);
            pass.setBindGroup(0, this.frameGroup);
            this.sceneDraw.draw(pass, false, i);
          }
        }
        pass.end();
        continue;
      }
      this.sceneDraw.collect(this.scene, camera, i);
      if (i >= 3 && i < 6) {
        if (!this.sceneDraw.hasCasters()) continue;
        this.soldierMask |= 1 << (i - 3);
      }
      const pass = encoder.beginRenderPass({
        label: 'Shadow ' + i,
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadows[i],
          depthLoadOp: 'clear',
          depthClearValue: 1,
          depthStoreOp: 'store',
        },
      });
      pass.setBindGroup(0, this.frameGroup);
      this.sceneDraw.draw(pass, false, i);
      pass.end();
    }
    this.shadowsStale = !this.shadowsKept;
    return { upload, baked };
  }

  private readonly probe = new THREE.SphericalHarmonics3();

  override light(sun: THREE.DirectionalLight, sky: THREE.LightProbe, dt: number, nearSun?: THREE.DirectionalLight) {
    super.light(sun, sky, dt, nearSun);
    this.probe.copy(sky.sh).scale(sky.intensity);
  }

  private writeFrame({ width, height, cloud }: ReturnType<typeof targets>, dt: number, meshHeight: number, detailScale: number) {
    const { camera, clouds, quality: q, data: d } = this;
    const projection = 0.5 * camera.projectionMatrix.elements[5];
    const focal = height * projection;
    // Both backends keep the same puff mesh across adaptive resolution steps.
    const ratio = this.renderer.getPixelRatio();
    const meshFocal = meshHeight * projection;
    const p = this.vp.copy(camera.projectionMatrix);
    // Infinite reversed Z. Close geometry keeps precision even above the entire city.
    p.elements[10] = 0;
    p.elements[14] = camera.near;
    p.multiply(camera.matrixWorldInverse).toArray(d);
    camera.matrixWorld.toArray(d, 16);
    this.matrices.forEach((m, i) => m.toArray(d, 32 + 16 * i));
    let at = 16 * (2 + this.matrices.length);
    const vec = (x: number, y: number, z: number, w: number) => {
      d[at++] = x;
      d[at++] = y;
      d[at++] = z;
      d[at++] = w;
    };
    const copy = (value: THREE.Vector3 | THREE.Color | THREE.Vector4, w = 0) => {
      value.toArray(d, at);
      if (!(value instanceof THREE.Vector4)) d[at + 3] = w;
      at += 4;
    };
    const u = (key: string) => clouds.uniforms.get(key)!.value;
    const t = (key: string) => this.tone.uniforms.get(key)!.value;
    const light = this.cloudShadows.cityWide!;
    const b = clouds.puffSettings;
    copy(camera.position, focal);
    const screenAt = at;
    vec(width, height, camera.near, this.time);
    copy(this.sunDir, light.castShadow ? light.shadow.intensity : 0);
    vec(light.color.r * light.intensity, light.color.g * light.intensity, light.color.b * light.intensity, 0);
    const fill = this.cloudShadows.u('shadowSky').value as THREE.Vector3;
    copy(fill);
    const below = u('hazeBelow'),
      gain = fill.length() / Math.max(0.0001, u('hazeFill').length());
    vec(below.x * gain, below.y * gain, below.z * gain, 0);
    for (const key of ['Zenith', 'Mid', 'Horizon', 'Glow', 'Anti', 'Sun', 'Amount']) copy(u('paint' + key));
    const shape = u('paintSunShape');
    vec(u('paintBand').x, shape.x, shape.y, +u('paintSingle'));
    for (const colour of clouds.toon.ramp) copy(colour);
    for (let i = 0; i < 4; i++) copy(clouds.awayRamp[i]);
    copy(clouds.field.puffMin, b.rimGain.value.x);
    copy(clouds.field.puffMax, b.rimGain.value.y);
    vec(SEA_BASE, SEA_RELIEF, SEA_SIZE, +!!clouds.field.sea);
    copy(this.player);
    copy(u('cloudHazeLayer'));
    copy(u('awayHazeLayer'));
    const near = u('cloudHazeRange'),
      away = u('awayHazeRange');
    vec(near.x, near.y, away.x, away.y);
    vec(u('hazeBeta'), u('hazeFar'), u('densityScale'), u('cloudShade'));
    // Scale the tessellation thresholds, never the render targets. Keep
    // matching CPU selection and vertex morphs when DPR changes.
    vec(detailScale, +q.cloudLight, +q.cloudPaint, u('directionalClouds'));
    const range = u('nearDetailRange');
    vec(range.x, range.y, u('cloudSpecular'), b.puffBlend.value);
    vec(u('textureStrength'), u('textureScale'), b.bands.value, b.lightSoftness.value);
    vec(t('agxExposure'), t('agxPower'), t('agxSat'), +t('grayscale'));
    copy(t('grade'));
    copy(t('gradeTint'));
    vec(
      this.bloomOn ? this.bloom.intensity : 0,
      this.paintWidth * ratio,
      this.paintDistance,
      this.ao.uniforms.get('aoIntensity')!.value
    );
    vec(q.longPlants, q.distantClouds, q.hazeLight, ratio);
    const paint = this.buildings;
    vec(
      paint?.paintConcrete.value ? BRUSHWORK.value : 0,
      SATURATION.value,
      +(paint?.gardens.value ?? false),
      shade.buildingSpecular.value
    );
    vec(
      shade.localShadowDepth.value,
      shade.lightSkyFade.value,
      shade.skyShadowFill.value,
      shade.skyShadowContrast.value
    );
    vec(
      shade.buildingBounce.value,
      shade.distantSunlight.value,
      shade.surfaceSpecularity.value,
      shade.surfaceWetness.value
    );
    vec(u('paintDirection').x, u('paintDirection').y, u('paintBand').y, u('skyHazeMix'));
    copy(u('paintRamps'));
    for (const key of ['paintTowardStops', 'paintAwayStops']) for (const stop of u(key)) copy(stop);
    copy(u('cloudHazeTint'));
    copy(u('awayHazeTint'));
    copy(u('hazeFill'), u('hazeDaylight'));
    copy(u('hazeBeam'), u('hazeExposure'));
    copy(u('hazeBelow'), u('hazeLiftLimit'));
    vec(u('shadowHaze'), u('awayHazeLight').x, u('hazeHighlightFade'), u('hazeAwayBeta'));
    vec(u('hazeHeightRate'), u('awayHeightRate'), u('upperHaze').x, u('upperHaze').y);
    vec(u('hazeCount'), u('hazeBlend'), u('hazeAwayCount'), u('hazeAwayBlend'));
    for (const key of ['hazePoints', 'hazeColours']) for (const stop of u(key)) copy(stop);
    vec(
      b.cloudShadowSoftness.value,
      b.cloudAO.value,
      b.cloudBounce.value,
      0.55 + 0.45 * THREE.MathUtils.smoothstep(this.sunDir.y, -0.04, 0.1)
    );
    vec(u('cloudHalfToneWidth'), u('cloudHighlightSoftness'), u('cloudAwaySoftness'), u('cloudSkylight'));
    copy(b.bounceColour.value, b.brushSoft.value);
    copy(clouds.awayRamp[4], b.billows.value);
    vec(b.bandCount.value, b.bounceBandCount.value, b.awayBandCount.value, b.awayBounceCount.value);
    for (const key of ['bandToward', 'bandAway', 'bandStyle', 'awayBandStyle'])
      for (const stop of b[key].value) copy(stop);
    for (const brush of b.bandBrush.value) vec(brush.x, brush.y, 0, 0);
    if (paint) {
      const ao = paint.occlusion;
      vec(ao.wallMode.value, ao.wallStrength.value, ao.wallReach.value, +ao.wallMask.value);
      copy(ao.wallDye.value, ao.wallBrush.value);
      vec(ao.wallBrushSize.value, paint.washWidth.value, paint.washStrength.value, 0);
    } else at += 12;
    vec(q.cloudInk || range.y > 0 ? u('olWidth') : 0, u('olDark'), u('olGrain'), u('olByDist'));
    vec(+q.richPaint, +q.smaa, q.effectAA, this.ao.uniforms.get('aoRadius')!.value);
    vec(u('paintOn') * u('paintDay'), u('hazeShadowStrength'), u('awayHazeLight').y, b.edgeSoft.value);
    vec(u('inCloud'), +u('fogInReach'), u('distantCloudContrast'), u('cloudFadeDistance'));
    copy(clouds.light.horizon);
    for (const c of this.probe.coefficients) copy(c);
    vec(
      shade.localShadowStart.value,
      shade.localShadowFade.value,
      shade.localShadowOpacity.value,
      shade.lightSkyBlend.value
    );
    vec(
      +shade.skyShadows.value,
      +shade.shadowByHeight.value,
      shade.skyShadowDarkenFactor.value,
      this.cloudShadows.u('sunShare').value
    );
    copy(shade.localBounceGain.value, shade.facadeContrast.value);
    copy(shade.bounceShift.value, shade.directionalBuildings.value);
    copy(shade.cloudShadowColour.value);
    copy(shade.awayShadowColour.value);
    copy(shade.buildingAwayLit.value, shade.buildingAwaySunlight.value);
    copy(shade.buildingAwayShade.value, shade.buildingAwayBounce.value);
    vec(
      shade.windowDepth.value,
      shade.buildingAwayWindowDepth.value,
      shade.windowFadeDistance.value,
      shade.buildingAwaySpecular.value
    );
    clouds.setPaintSize(this.renderer.pageHeight, height);
    copy(u('edgeBrush'));
    copy(u('edgeWash'), u('washVariation'));
    const foldsAt = at;
    vec(clouds.foldRadius.value.x, clouds.foldRadius.value.y, clouds.foldWash.value, u('softEdge'));
    vec(b.brushShadow.value, b.bounceTexture.value, b.litNoise.value, b.dryLight.value);
    vec(+q.separateHaze, u('olRatio'), u('resolveKnee'), u('skyBrushwork'));
    vec(this.ao.uniforms.get('skyShare')!.value, light.shadow.camera.right, light.shadow.bias, +q.cloudInk);
    const closeShadow = this.cloudShadows.cityNear!.shadow;
    vec(closeShadow.bias, closeShadow.normalBias, closeShadow.radius, light.shadow.normalBias);
    const baked = this.cityShadow.uniforms;
    const castersAt = at;
    vec(+this.playerOn, this.soldierMask, baked.cityBakedOn.value ? baked.cityBakedRange.value : 0, baked.cityBakedBias.value.x);
    copy(u('skylineTone'), +!!clouds.skyline);
    vec(BRUSHWORK.value, +(paint?.paintConcrete.value ?? false), +(paint?.plantShadows.value ?? false), camera.far);
    copy(this.cloudShadows.u('csSun').value, this.cloudShadows.u('csFar').value);
    if (this.rain?.roofs.value) {
      for (const key of ['roofMin', 'roofMax']) for (const corner of this.rain[key].value) copy(corner);
    } else at += 64;
    vec(VOLUMETRIC_MAX_BLUR, +u('hazeHasBlur'), +this.settings.cachedAir, DECK_CURVE_SCALE);
    const ground = u('groundHaze');
    vec(ground.x, ground.y, u('colourWidth'), u('colourStrokeOpacity'));
    const school = this.sceneDraw.schools?.light;
    const schoolAt = at;
    vec(school?.width ?? 1, school?.sampleCount ?? 0, 1 - Math.exp(-dt / 0.18), +q.fishLight);
    vec(meshFocal, meshHeight, this.transport.sampleIndex, +this.luminous);
    vec(...this.transport.parameters(this.settings.probeRays));
    vec(BRUSHWORK.value * shade.shadowBrushAmount.value, shade.shadowBrushSize.value, shade.shadowBrushSoft.value, shade.shadowBrushVariation.value);
    this.device.queue.writeBuffer(this.frameBuffer, 0, d, 0, at);
    // The puff and resolve passes measure footprints and brush radii in
    // cloud pixels. The world and final composite stay at canvas resolution.
    const shared = cloud.width === width && cloud.height === height;
    if (!shared) {
      const scale = cloud.height / height;
      d[screenAt - 1] = cloud.height * projection;
      d[screenAt] = cloud.width;
      d[screenAt + 1] = cloud.height;
      d[foldsAt] *= scale;
      d[foldsAt + 1] *= scale;
      this.device.queue.writeBuffer(this.cloudBuffer, 0, d, 0, at);
    }
    // writeBuffer has snapshotted both frames. Compare actual cloud-pixel
    // uniforms, omitting only frame.wgsl fields unused by pigment and resolve.
    d.fill(0, 32 + 2 * 16, 32 + 6 * 16); // player and soldier shadow matrices
    d[screenAt + 3] = 0;                  // animation time
    d[castersAt] = d[castersAt + 1] = 0;
    d.fill(0, schoolAt, schoolAt + 4);
    d[schoolAt + 6] = 0;                  // stochastic probe index
    return { meshFocal, frame: shared ? this.frameGroup : this.cloudGroup };
  }

  render(dt: number) {
    this.clouds.updateFog(this.camera.position, dt);
    const { device, renderer, sceneDraw } = this;
    const { width, height } = renderer.domElement;
    const fast = this.settings.cachedAir;
    const { cloudWidth, cloudHeight, meshHeight, meshRatio } =
      this.clouds.targets(renderer.pageWidth, renderer.pageHeight, width, height, renderer.getPixelRatio());
    const detailScale = cloudDetailScale(this.settings, meshRatio);
    let size = this.sized;
    if (
      !size || fast !== size.fast || width !== size.width || height !== size.height ||
      cloudWidth !== size.cloud.width || cloudHeight !== size.cloud.height
    ) {
      size = targets(device, this.frameTextures, width, height, cloudWidth, cloudHeight, this.input, this.finish, this.cloudDraw, sceneDraw, fast);
      this.sized = size;
    }
    this.wisps.uniforms.uRes.value.set(width, height);
    this.wisps.uniforms.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    this.scene.updateMatrixWorld();
    this.transport.updateInstances();
    this.camera.updateMatrixWorld();
    sceneDraw.mask = !!this.buildings?.occlusion.wallMask.value;
    sceneDraw.begin();
    const encoder = device.createCommandEncoder({ label: 'Soar' });
    const shadows = this.shadowPasses(encoder);
    const { meshFocal, frame: cloudFrame } = this.writeFrame(size, dt, meshHeight, detailScale);
    const lighting = this.cloudDraw.prepare();
    this.transport.gather(encoder, lighting);
    if (fast && !sceneDraw.mask) this.cloudDraw.lightAir(encoder, this.frameGroup, lighting);
    sceneDraw.lightSchools(encoder, this.frameGroup, lighting);
    if (this.clouds.skyline && !sceneDraw.mask) {
      this.horizon.render(encoder, this.clouds.skyline, size, this.frameGroup, lighting);
    }
    if (!sceneDraw.mask && !this.cloudPaintMatches(size.cloud, lighting)) {
      this.cloudDraw.paint(encoder, size.cloud, cloudFrame, lighting, meshFocal, detailScale);
      this.paintedInputs.set(this.data);
      this.paintedTargets = size.cloud;
      this.paintedField = lighting;
    }
    sceneDraw.collect(this.scene, this.camera);
    const world = encoder.beginRenderPass({
      label: 'World',
      colorAttachments: [
        {
          view: size.colour,
          resolveTarget: sceneDraw.mask ? size.hdr : size.surface,
          loadOp: 'clear',
          clearValue: sceneDraw.mask ? [1, 1, 1, 1] : [0, 0, 0, 0],
          storeOp: 'discard',
        },
      ],
      depthStencilAttachment: { view: size.depth, depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'store' },
    });
    world.setBindGroup(0, this.frameGroup);
    world.setBindGroup(2, lighting);
    world.setBindGroup(3, size.world);
    sceneDraw.drawWorld(world);
    world.end();
    sceneDraw.drawLines(encoder, size.surface, size.pencilDepth, this.frameGroup, lighting, size.visibility.pencil);
    if (!sceneDraw.mask) {
      // At 1x, compose directly into HDR. Effects sample the world depth
      // themselves, so the world and cloud geometry can keep their 4x AA.
      const effectAA = this.settings.multisampleEffects;
      const mix = encoder.beginRenderPass({
        label: 'Cloud contact, air and translucent effects',
        colorAttachments: [effectAA
          ? { view: size.colour, resolveTarget: size.hdr, loadOp: 'clear', storeOp: 'discard' }
          : { view: size.hdr, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: effectAA ? { view: size.depth, depthReadOnly: true } : undefined,
      });
      mix.setBindGroup(0, this.frameGroup);
      mix.setBindGroup(2, lighting);
      mix.setBindGroup(3, size.backdrop);
      this.cloudDraw.compose(mix, size.cloud, effectAA);
      mix.setBindGroup(3, size.visibility.effects);
      sceneDraw.draw(mix, true);
      mix.end();
    }
    sceneDraw.end();

    size.post.render(
      encoder,
      this.frameGroup,
      renderer.context.getCurrentTexture().createView(),
      sceneDraw.mask,
      this.clouds.haze.uniforms.hazeHasBlur.value,
      this.bloomOn,
      this.paintWidth > 0,
      this.quality.smaa
    );
    device.queue.submit([encoder.finish()]);
    shadows?.upload?.destroy();
    const baked = shadows?.baked;
    if (baked?.save && baked.tile) void baked.save(readCityDepth(device, this.shadows[6], baked.tile));
  }
}
