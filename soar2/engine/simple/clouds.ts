import * as THREE from 'three';
import { ShaderPass } from 'postprocessing';
import type { CloudsEffect, VolumeRenderer } from '../../../soar/src/cloudvol';
import { random } from '../../../soar/src/world';
import type { Quality } from '../../../soar/src/quality';
import type { CloudLight } from '../cloudLight';
import { cloudImpressions } from '../cloudBrush';
import { march } from '../clouds';
import { cloudClearance, CLEARANCE_RANGE } from './clearance';
import { WallCover } from './wallCover';

/** One raymarch of the clouds: no cloud mesh, no grids to fill in, no
 * separate pigment pass. Each ray strides through clear air and samples the
 * skin of at most three surfaces. */
export class SimpleClouds implements VolumeRenderer {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, {
    count: 3, type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter,
  });
  // The picture's own pass pulls the wet colour around, see picture.ts.
  readonly colourShift = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  private readonly clear = new THREE.Data3DTexture();
  private readonly fieldMetres = new THREE.Uniform(88);
  private readonly detailed = new THREE.Uniform(true);
  private readonly pass: ShaderPass;
  private version = -1;
  readonly brushOrigin = new THREE.Vector3();
  readonly streaks: THREE.DataTexture;
  private seed?: number;
  /** Cloud pixels to a canvas pixel, each way. */
  scale = 0.5;
  /** Draws the nearby walls ahead of the march, when that is on. */
  nearWalls?: () => { walls: THREE.Object3D; camera: THREE.Camera } | undefined;
  private readonly cover = new WallCover();
  private readonly wallsKnown = new THREE.Uniform(false);

  constructor(private readonly clouds: CloudsEffect, private readonly canopy: CloudLight) {
    this.colourShift.needsUpdate = true;
    this.clear.format = THREE.RedFormat;
    this.clear.unpackAlignment = 1;
    this.clear.minFilter = this.clear.magFilter = THREE.LinearFilter;
    const { data, size } = cloudImpressions();
    this.streaks = new THREE.DataTexture(data, size, size);
    this.streaks.wrapS = this.streaks.wrapT = THREE.RepeatWrapping;
    this.streaks.magFilter = THREE.LinearFilter;
    this.streaks.minFilter = THREE.LinearMipmapLinearFilter;
    this.streaks.generateMipmaps = this.streaks.needsUpdate = true;
    this.pass = new ShaderPass(new THREE.ShaderMaterial({
      name: 'SimpleClouds', depthWrite: false, depthTest: false,
      // The most steps a ray may take. One that skims the low clouds needs up
      // to about 600 to reach the far banks. With too few it stops short and
      // leaves a hole with the sky showing through. Most rays end far sooner.
      defines: { TRACED: 600, CLEARANCE_RANGE: CLEARANCE_RANGE.toFixed(1) },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: march,
      uniforms: {
        ...Object.fromEntries(clouds.uniforms), ...canopy.uniforms,
        tShape: clouds.field.uniforms.tShape, tDetail: clouds.field.uniforms.tDetail,
        stepScale: { value: 1 }, detailed: this.detailed,
        tClearance: { value: this.clear }, fieldMetres: this.fieldMetres,
        tWallCover: { value: this.cover.texture }, wallsKnown: this.wallsKnown,
      },
    }));
  }

  setQuality(quality: Quality) {
    this.scale = quality.cloudLight ? 0.5 : 0.35;
    this.detailed.value = quality.cloudLight;
  }

  private measure() {
    const { puffs, puffMin, puffMax } = this.clouds.field;
    if (puffs.version === this.version) return;
    this.version = puffs.version;
    const size = puffMax.clone().sub(puffMin), image = puffs.image as unknown as { data: Uint8Array; width: number; height: number; depth: number };
    // The field is stored with altitude across, see bakePuffs.
    this.clear.dispose();
    this.clear.image = cloudClearance(image, [size.y, size.x, size.z]) as never;
    this.clear.needsUpdate = true;
    this.fieldMetres.value = 2 * Math.max(44, size.y / image.width, size.x / image.height, size.z / image.depth);
  }

  render(renderer: THREE.WebGLRenderer, width: number, height: number) {
    this.measure();
    this.canopy.update(renderer);
    this.target.setSize(Math.ceil(width * this.scale), Math.ceil(height * this.scale));
    const { paintSeed } = this.clouds.field;
    if (paintSeed !== this.seed) {
      const next = random(this.seed = paintSeed);
      this.brushOrigin.set(next(), next(), next());
    }
    const walls = this.nearWalls?.();
    this.wallsKnown.value = !!walls;
    if (walls) this.cover.render(renderer, walls.walls, walls.camera, this.target.width, this.target.height);
    renderer.setRenderTarget(this.target);
    renderer.clear(true, false, false);
    this.pass.render(renderer, null, this.target);
    return this.target;
  }

  dispose() {
    this.target.dispose();
    this.cover.dispose();
    this.colourShift.dispose();
    this.clear.dispose();
    this.streaks.dispose();
    this.pass.dispose();
  }
}
