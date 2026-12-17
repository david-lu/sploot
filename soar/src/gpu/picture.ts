import * as THREE from 'three';
import { BRUSHWORK } from '../brushstroke';
import { SATURATION } from '../city';
import type { BuildingPaint } from '../plaster';
import { SHADOW_UNIFORMS as shade } from '../shadowColour';
import { Lighting } from '../takram';
import { SEA_BASE, SEA_SIZE, type Cloud } from '../world';
import { SEA_RELIEF } from '../puffs';
import { QUALITY_PRESETS, type Quality } from '../quality';
import { shadowSize } from '../mobile';
import { GpuRenderer, bind, buffer } from './device';
import { Clouds } from './clouds';
import { SceneDraw } from './scene';
import frame from './frame.wgsl?raw';
import air from './air.wgsl?raw';
import cloud from './cloud.wgsl?raw';
import mesh from './mesh.wgsl?raw';
import grade from './grade.wgsl?raw';

function targets(
  device: GPUDevice,
  width: number,
  height: number,
  fogLayout: GPUBindGroupLayout,
  storage: GPUBindGroupLayout,
  display: GPUBindGroupLayout
) {
  const size = { width, height };
  const render = GPUTextureUsage.RENDER_ATTACHMENT,
    sample = GPUTextureUsage.TEXTURE_BINDING;
  const colour = device.createTexture({ size, format: 'rgba16float', sampleCount: 4, usage: render });
  const depth = device.createTexture({ size, format: 'depth32float', sampleCount: 4, usage: render | sample });
  const hdr = device.createTexture({ size, format: 'rgba16float', usage: render | sample });
  const volume = device.createTexture({
    label: 'Air along view rays',
    size: [Math.ceil(width / 12), Math.ceil(height / 12), 40],
    format: 'rgba16float',
    dimension: '3d',
    usage: GPUTextureUsage.STORAGE_BINDING | sample,
  });
  const view = volume.createView();
  const fog = device.createBindGroup({ layout: fogLayout, entries: [{ binding: 1, resource: view }] });
  const output = bind(device, storage, view);
  const post = bind(device, display, hdr.createView(), depth.createView());
  return {
    width,
    height,
    fog,
    output,
    post,
    volume,
    colour: colour.createView(),
    depth: depth.createView(),
    hdr: hdr.createView(),
    destroy() {
      for (const t of [colour, depth, hdr, volume]) t.destroy();
    },
  };
}

function shadowTexture(device: GPUDevice, size: number, layers: number) {
  return device.createTexture({
    size: [size, size, layers],
    format: 'depth24plus',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
  });
}

export class GpuPicture extends Lighting {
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
  private readonly cloudDraw: Clouds;
  private readonly scatter: GPUComputePipeline;
  private readonly finish: GPURenderPipeline;
  private readonly frameBuffer: GPUBuffer;
  private readonly frameGroup: GPUBindGroup;
  private readonly empty: GPUBindGroup;
  private readonly input: GPUBindGroupLayout;
  private readonly output: GPUBindGroupLayout;
  private readonly shadows: GPUTextureView[];
  private readonly actor = new THREE.OrthographicCamera(-24, 24, 24, -24, 1, 220);
  private readonly player = new THREE.Vector3();
  private readonly matrices = Array.from({ length: 3 }, () => new THREE.Matrix4());
  private readonly vp = new THREE.Matrix4();
  private readonly data = new Float32Array(1280);
  buildings?: BuildingPaint;
  private sized?: ReturnType<typeof targets>;
  time = 0;
  private quality: Quality = QUALITY_PRESETS.High;
  private paintWidth = 0;
  private paintDistance = 0;
  private bloomOn = false;

  constructor(
    private renderer: GpuRenderer,
    private scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    sun: THREE.Vector3,
    base: string,
    clouds: readonly Cloud[]
  ) {
    super(camera, sun, base, clouds);
    const device = (this.device = renderer.device);
    const compute = GPUShaderStage.COMPUTE,
      fragment = GPUShaderStage.FRAGMENT;
    const all = compute | fragment | GPUShaderStage.VERTEX;
    const layout = (entries: GPUBindGroupLayoutEntry[]) => device.createBindGroupLayout({ entries });
    const uniform = layout([{ binding: 0, visibility: all, buffer: {} }]);
    this.frameBuffer = buffer(device, 'Lighting and view', this.data.byteLength, GPUBufferUsage.UNIFORM);
    this.frameGroup = bind(device, uniform, { buffer: this.frameBuffer });
    const lighting = layout([
      { binding: 0, visibility: all, sampler: {} },
      { binding: 1, visibility: all, sampler: {} },
      { binding: 2, visibility: all, sampler: { type: 'comparison' } },
      { binding: 3, visibility: all, texture: { sampleType: 'depth', viewDimension: '2d-array' } },
      { binding: 4, visibility: all, texture: { sampleType: 'depth' } },
      { binding: 5, visibility: all, texture: { viewDimension: '3d' } },
      { binding: 6, visibility: all, texture: { viewDimension: '3d' } },
      { binding: 7, visibility: all, texture: {} },
    ]);
    this.output = layout([
      { binding: 0, visibility: compute, storageTexture: { format: 'rgba16float', viewDimension: '3d' } },
    ]);
    this.input = layout([{ binding: 1, visibility: fragment, texture: { viewDimension: '3d' } }]);
    const empty = layout([]);
    this.empty = bind(device, empty);
    const city = shadowTexture(device, shadowSize, 2),
      actor = shadowTexture(device, 2048, 1);
    this.shadows = [0, 1].map((baseArrayLayer) => city.createView({ baseArrayLayer, arrayLayerCount: 1, dimension: '2d' }));
    this.shadows.push(actor.createView());
    const module = device.createShaderModule({ label: 'Sky, air and surfaces', code: frame + air + cloud + mesh });
    this.scatter = device.createComputePipeline({
      label: 'Integrate atmosphere',
      layout: device.createPipelineLayout({ bindGroupLayouts: [uniform, empty, lighting, this.output] }),
      compute: { module, entryPoint: 'scatter' },
    });
    this.sceneDraw = new SceneDraw(device, module, uniform, lighting, this.input);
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
    const display = device.createShaderModule({ label: 'Display grade', code: frame + grade });
    this.finish = device.createRenderPipeline({
      label: 'Resolve colour and grade',
      layout: device.createPipelineLayout({
        bindGroupLayouts: [
          uniform,
          layout([
            { binding: 0, visibility: fragment, texture: {} },
            { binding: 1, visibility: fragment, texture: { sampleType: 'depth', multisampled: true } },
          ]),
        ],
      }),
      vertex: { module: display, entryPoint: 'fullscreen' },
      fragment: { module: display, entryPoint: 'finish', targets: [{ format: renderer.format }] },
    });
  }

  setQuality(q: Quality, nearCloudRange = 0) {
    this.quality = q;
    this.clouds.setQuality(q, nearCloudRange);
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
  playerAt(x: number, y: number, z: number) {
    this.player.set(x, y, z);
    this.clouds.uniforms.get('cloudHazePlayer')!.value.copy(this.player);
  }

  private shadowPasses(encoder: GPUCommandEncoder) {
    const wide = this.cloudShadows.cityWide!,
      near = this.cloudShadows.cityNear!;
    if (!wide.castShadow) return;
    this.actor.position.copy(this.player).addScaledVector(this.shadowDir, 80);
    this.actor.lookAt(this.player);
    this.actor.updateMatrixWorld();
    for (let i = 0; i < 3; i++) {
      const light = i === 0 ? wide : near;
      let camera = this.actor;
      if (i < 2) {
        if (!light.shadow.needsUpdate && !this.shadowsStale) continue;
        light.shadow.updateMatrices(light);
        light.shadow.needsUpdate = false;
        camera = light.shadow.camera;
      }
      this.matrices[i].multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.sceneDraw.collect(this.scene, camera, i);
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
  }

  private writeFrame(width: number, height: number) {
    const { camera, clouds, quality: q, data: d } = this;
    const focal = height * 0.5 * camera.projectionMatrix.elements[5];
    const p = this.vp.copy(camera.projectionMatrix);
    // Infinite reversed Z. Close geometry keeps precision even above the entire city.
    p.elements[10] = 0;
    p.elements[14] = camera.near;
    p.multiply(camera.matrixWorldInverse).toArray(d);
    camera.matrixWorld.toArray(d, 16);
    this.matrices.forEach((m, i) => m.toArray(d, 32 + 16 * i));
    let at = 80;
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
    copy(clouds.field.puffMin);
    copy(clouds.field.puffMax);
    vec(SEA_BASE, SEA_RELIEF, SEA_SIZE, +!!clouds.field.sea);
    copy(this.player);
    copy(u('cloudHazeLayer'));
    copy(u('awayHazeLayer'));
    const near = u('cloudHazeRange'),
      away = u('awayHazeRange');
    vec(near.x, near.y, away.x, away.y);
    vec(u('hazeBeta'), u('hazeFar'), u('densityScale'), u('cloudShade'));
    vec(b.detailScale.value, +q.cloudLight, +q.cloudPaint, u('directionalClouds'));
    const range = u('nearDetailRange');
    vec(range.x, range.y, u('cloudSpecular'), b.puffBlend.value);
    vec(u('textureStrength'), u('textureScale'), b.bands.value, b.lightSoftness.value);
    vec(t('agxExposure'), t('agxPower'), t('agxSat'), +t('grayscale'));
    copy(t('grade'));
    copy(t('gradeTint'));
    const ratio = this.renderer.getPixelRatio();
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
    vec(shade.localShadowDepth.value, shade.lightSkyFade.value, shade.skyShadowFill.value, shade.skyShadowContrast.value);
    vec(shade.buildingBounce.value, shade.distantSunlight.value, shade.surfaceSpecularity.value, shade.surfaceWetness.value);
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
      THREE.MathUtils.smoothstep(this.sunDir.y, -0.03, 0.05)
    );
    vec(u('cloudHalfToneWidth'), u('cloudHighlightSoftness'), u('cloudAwaySoftness'), u('cloudSkylight'));
    copy(b.bounceColour.value, b.brushSoft.value);
    copy(clouds.awayRamp[4], b.billows.value);
    vec(b.bandCount.value, b.bounceBandCount.value, b.awayBandCount.value, b.awayBounceCount.value);
    for (const key of ['bandToward', 'bandAway', 'bandStyle', 'awayBandStyle']) for (const stop of b[key].value) copy(stop);
    if (paint) {
      const ao = paint.occlusion;
      vec(ao.wallMode.value, ao.wallStrength.value, ao.wallReach.value, +ao.wallMask.value);
      copy(ao.wallDye.value, ao.wallBrush.value);
      vec(ao.wallBrushSize.value, paint.washWidth.value, paint.washStrength.value, 0);
    } else at += 12;
    vec(q.cloudInk ? u('olWidth') : 0, u('olDark'), u('olGrain'), u('olByDist'));
    vec(+q.richPaint, +q.smaa, q.effectAA, this.ao.uniforms.get('aoRadius')!.value);
    this.device.queue.writeBuffer(this.frameBuffer, 0, d, 0, at);
    return focal;
  }

  render() {
    const { device, renderer, sceneDraw } = this;
    const { width, height } = renderer.domElement;
    if (!this.sized || width !== this.sized.width || height !== this.sized.height) {
      this.sized?.destroy();
      this.sized = targets(device, width, height, this.input, this.output, this.finish.getBindGroupLayout(1));
    }
    const size = this.sized;
    this.wisps.uniforms.uRes.value.set(width, height);
    this.wisps.uniforms.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    this.scene.updateMatrixWorld();
    this.camera.updateMatrixWorld();
    sceneDraw.mask = !!this.buildings?.occlusion.wallMask.value;
    sceneDraw.begin();
    const encoder = device.createCommandEncoder({ label: 'Soar' });
    this.shadowPasses(encoder);
    const focal = this.writeFrame(width, height);
    const lighting = this.cloudDraw.prepare();
    const air = encoder.beginComputePass({ label: 'Atmosphere' });
    air.setPipeline(this.scatter);
    air.setBindGroup(0, this.frameGroup);
    air.setBindGroup(1, this.empty);
    air.setBindGroup(2, lighting);
    air.setBindGroup(3, size.output);
    air.dispatchWorkgroups(Math.ceil(size.volume.width / 8), Math.ceil(size.volume.height / 8));
    air.end();

    sceneDraw.collect(this.scene, this.camera);
    const world = encoder.beginRenderPass({
      label: 'World',
      colorAttachments: [
        { view: size.colour, resolveTarget: size.hdr, loadOp: 'clear', clearValue: [1, 1, 1, 1], storeOp: 'discard' },
      ],
      depthStencilAttachment: { view: size.depth, depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'store' },
    });
    world.setBindGroup(0, this.frameGroup);
    world.setBindGroup(2, lighting);
    world.setBindGroup(3, size.fog);
    sceneDraw.draw(world);
    if (!sceneDraw.mask) this.cloudDraw.draw(world, focal);
    sceneDraw.draw(world, true);
    world.end();
    sceneDraw.end();

    const display = encoder.beginRenderPass({
      label: 'Display',
      colorAttachments: [{ view: renderer.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    display.setPipeline(this.finish);
    display.setBindGroup(0, this.frameGroup);
    display.setBindGroup(1, size.post);
    display.draw(3);
    display.end();
    device.queue.submit([encoder.finish()]);
  }
}
