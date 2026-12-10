/**
 * Clouds, raymarched: real volumes of cloud you can see into and fly through,
 * after the way Horizon Zero Dawn's (Schneider, "Nubis") and Frostbite's
 * (Hillaire) are drawn, cut down to run every frame in a browser.
 *
 * Where cloud is: the world's cloud boxes, each baked into a 3D map of
 * coverage as a cumulus (a flat base, heaped up in the middle), once at load.
 * Its shape: that coverage eaten into by tiling billowy noise (Worley), the
 * big billows first and finer wisps at its edges.
 *
 * Its light: from each point in it, a few steps towards the sun, and how much
 * cloud they pass through (Beer's law), with the light that's scattered on
 * through it again (a few fainter, softer octaves of the same, after
 * Wrenninge), thrown mostly forwards (two Henyey-Greenstein lobes: the
 * silver lining when you look towards the sun); and the sky's light, less of
 * it under thick cloud, so a cumulus darkens to its base.
 *
 * Kept quick: drawn at half the resolution (a quarter of the pixels), each
 * ray only between where it enters and leaves the clouds' bounds and no
 * further than the first solid thing it meets, striding across empty air
 * and stopping once nothing more shows through. Each ray starts a little
 * further in each frame, and each frame is averaged with the last ones
 * (moved to where they were on the screen then, and held to what's around
 * them now, so nothing smears), so what would be grain comes out smooth.
 * Brought up to full size by depth as well as distance, so the edge of
 * anything in front of a cloud stays sharp.
 *
 * And laid in with the rest: the solid world is drawn first (to a target
 * with its depth), then the clouds (against that depth), then both to the
 * screen with the clouds' depth where they're thick, and last the world's
 * see-through things (an updraft's lines, beacons, streaks), so those are
 * hidden behind a cloud and drawn over one they're in front of.
 */

import * as THREE from 'three';
import { type Cloud, random } from './world';

/** Her own shadow: the layer her meshes are put on to be drawn alone into its map, how far (m) either way of her
 *  it reaches, and the map's size (px). */
const PLAYER_LAYER = 7, PLAYER_REACH = 4, PLAYER_MAP = 1024;

/** Coverage map size (voxels). */
const CX = 256, CY = 112, CZ = 256;

export class CloudRenderer {
  private sceneRT: THREE.WebGLRenderTarget;
  private cloudRT: THREE.WebGLRenderTarget;
  /** The clouds averaged over the last frames (two, turn about: last frame's read, this frame's written). */
  private history: THREE.WebGLRenderTarget[];
  private resolveMat: THREE.RawShaderMaterial;
  private prevViewProj = new THREE.Matrix4();
  private fresh = true;
  private frame = 0;
  private cloudMat: THREE.RawShaderMaterial;
  private compositeMat: THREE.RawShaderMaterial;
  private quad: THREE.Mesh;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private size = new THREE.Vector2();
  private hidden: THREE.Object3D[] = [];
  /** How many cloud pixels to a screen pixel, each way, against the page's own pixels (not the display's). */
  scale = 0.5;

  /** The light whose shadows (the buildings') fall on the clouds too, once it has some. */
  private shadowLight?: THREE.DirectionalLight;
  /**
   * The sun's shadow map is made again each frame, unless `shadowsKept`: then only on a frame `shadowsStale` has been
   * set for (what casts them stands still, so main.ts sets it when the shadow box moves, the sun does, or a building
   * near enough to cast changes).
   */
  shadowsKept = false;
  shadowsStale = true;
  /** Her own shadow (see playerShadow): her meshes, where she is, whether it's on, how dark (the sun's share of the light). */
  private player?: { roots: THREE.Object3D[]; at: THREE.Vector3; on: boolean };
  playerShadowStrength = 0.6;
  private playerRT = new THREE.WebGLRenderTarget(PLAYER_MAP, PLAYER_MAP, { depthTexture: new THREE.DepthTexture(PLAYER_MAP, PLAYER_MAP, THREE.FloatType) });
  private playerCam = new THREE.OrthographicCamera(-PLAYER_REACH, PLAYER_REACH, PLAYER_REACH, -PLAYER_REACH, -80, 80);
  private playerViewProj = new THREE.Matrix4();

  constructor(private renderer: THREE.WebGLRenderer, boxes: readonly Cloud[], private sun: THREE.Vector3) {
    const { cover, min, max } = coverage(boxes);
    // The sea of cloud over the bottom of the world (its puffs: the boxes lying low), carried on past the world's
    // edge to the horizon in the shader, so it doesn't stop in a line.
    // (The big formations' clouds, which rise out of it, aren't its.)
    const low = boxes.filter((b) => b.max[1] < 120 && !b.shape);
    const floorLow = low.length ? Math.min(...low.map((b) => b.min[1])) : 1e9, floorHigh = low.length ? Math.max(...low.map((b) => b.max[1])) : 1e9;
    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: 4,
      depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType),
    });
    this.cloudRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2, depthBuffer: false });
    for (const t of this.cloudRT.textures) { t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; }
    this.cloudRT.textures[1].minFilter = this.cloudRT.textures[1].magFilter = THREE.NearestFilter;
    this.history = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, count: 2, depthBuffer: false }));
    for (const h of this.history) for (const t of h.textures) { t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; }

    this.cloudMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tDepth: { value: this.sceneRT.depthTexture },
        tCover: { value: cover },
        tShape: { value: worleyTexture(64, [4, 8, 16], [0.6, 0.28, 0.12], 11) },
        tDetail: { value: worleyTexture(32, [3, 6, 12], [0.55, 0.3, 0.15], 17) },
        boundsMin: { value: min },
        boundsMax: { value: max },
        floorLow: { value: floorLow },
        floorHigh: { value: floorHigh },
        projInv: { value: new THREE.Matrix4() },
        viewInv: { value: new THREE.Matrix4() },
        camPos: { value: new THREE.Vector3() },
        sunDir: { value: new THREE.Vector3() },
        // (A warm sun and a blue sky: the lit side a little golden, the shade plainly blue.)
        sunColour: { value: new THREE.Color(0xfff0dc).multiplyScalar(1.35) },
        skyColour: { value: new THREE.Color(0x9cb6e2).multiplyScalar(1.15) },
        // (From below: the sea of cloud under the world, in shade itself, not green ground.)
        groundColour: { value: new THREE.Color(0x9aaccb).multiplyScalar(0.5) },
        fogColour: { value: new THREE.Color() },
        fogSun: { value: new THREE.Color() },
        fogSunAmount: { value: 1 },
        saturation: { value: 1.15 },
        fogNear: { value: 1500 },
        fogFar: { value: 7000 },
        time: { value: 0 },
        frame: { value: 0 },
        densityScale: { value: 1 },
        billow: { value: 430 },
        wisps: { value: 0.55 },
        forward: { value: 0.6 },
        stepScale: { value: 1 },
        wind: { value: 1 },
        tShadow: { value: null },
        tPlayer: { value: null },
        playerViewProj: { value: new THREE.Matrix4() },
        shadowMatrix: { value: new THREE.Matrix4() },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: CLOUD_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.resolveMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tCur: { value: this.cloudRT.textures[0] },
        tCurDist: { value: this.cloudRT.textures[1] },
        tHist: { value: null },
        tHistDist: { value: null },
        projInv: { value: new THREE.Matrix4() },
        viewInv: { value: new THREE.Matrix4() },
        prevViewProj: { value: new THREE.Matrix4() },
        camPos: { value: new THREE.Vector3() },
        texel: { value: new THREE.Vector2() },
        fresh: { value: 1 },
        smoothing: { value: 0.94 },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: RESOLVE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.compositeMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        tScene: { value: this.sceneRT.texture },
        tDepth: { value: this.sceneRT.depthTexture },
        tClouds: { value: null },
        tCloudDist: { value: null },
        proj: { value: new THREE.Matrix4() },
        projInv: { value: new THREE.Matrix4() },
        cloudSize: { value: new THREE.Vector2() },
        viewInv: { value: new THREE.Matrix4() },
        tPlayer: { value: null },
        playerViewProj: { value: new THREE.Matrix4() },
        playerStrength: { value: 0.6 },
        hazeColour: { value: new THREE.Color() },
        hazeSun: { value: new THREE.Color() },
        hazeSunAmount: { value: 1 },
        sunView: { value: new THREE.Vector3() },
        shadeHalf: { value: 2500 },
        litHalf: { value: 8000 },
        hazeFar: { value: 7000 },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: true,
      depthFunc: THREE.AlwaysDepth,
      depthWrite: true,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.cloudMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  /**
   * The clouds' colours, to set: the sun's light on them, the sky's light in their shade (each a colour, and how
   * bright), and how rich they're drawn (1: as the light alone makes them).
   */
  setColours(sun: THREE.ColorRepresentation, shade: THREE.ColorRepresentation, saturation: number) {
    const u = this.cloudMat.uniforms;
    (u.sunColour.value as THREE.Color).set(sun).multiplyScalar(1.35);
    (u.skyColour.value as THREE.Color).set(shade).multiplyScalar(1.15);
    u.saturation.value = saturation;
  }

  /**
   * Her own shadow, sharp (the sun's shadow map is spread over two kilometres; hers is a few metres about her):
   * her meshes, drawn alone from the sun into a map of their own each frame, and whatever's behind her from the sun
   * darkened by it (the buildings, a platform, her own body, the clouds). `playerAt` says where she is each frame.
   */
  playerShadow(roots: THREE.Object3D[]) {
    this.player = { roots, at: new THREE.Vector3(), on: false };
    const t = this.playerRT.depthTexture!;
    t.compareFunction = THREE.LessEqualCompare;
    t.minFilter = t.magFilter = THREE.LinearFilter;
  }

  /** Where she is (and whether her shadow's drawn at all). */
  playerAt(x: number, y: number, z: number, on: boolean) {
    if (!this.player) return;
    this.player.at.set(x, y, z);
    this.player.on = on;
  }

  /** The buildings' shadows from this light fall on the clouds as well (the clouds cast none themselves). */
  /**
   * The air's haze on the world (aerial perspective, the painter's way): how far off (m) the shade has gone half to
   * the sky's colour, and how far the lit sides have; the lit sides hold out further, the darks go first.
   */
  setHaze(shadeHalf: number, litHalf: number) {
    const c = this.compositeMat.uniforms;
    c.shadeHalf.value = shadeHalf;
    c.litHalf.value = litHalf;
  }

  /**
   * The sun in the air: the air between the eye and a thing scatters light in toward the eye, and the further off the
   * thing the more of what's seen is that light and the less the thing's own (L = L0 * Fex + Lin, as Hoffman and
   * Preetham have it). Its colour depends on which way one looks: toward the sun it's the sun's (the scattering is
   * strongly forward: a wide lobe and a tight one round the sun), away from it the haze's own, cooler. So far-off
   * shade goes warm and pale toward the sun and cool and pale away from it, and near shade stays dark.
   */
  setSunHaze(colour: THREE.ColorRepresentation, amount: number) {
    for (const u of [this.cloudMat.uniforms, this.compositeMat.uniforms]) {
      ((u.fogSun ?? u.hazeSun).value as THREE.Color).set(colour);
      (u.fogSunAmount ?? u.hazeSunAmount).value = amount;
    }
  }

  /** The volumetric settings (see the Clouds section of the options panel). */
  setVolume(o: { resolution: number; steps: number; smoothing: number; density: number; billow: number; wisps: number; forward: number; wind: number }) {
    this.scale = o.resolution;
    const u = this.cloudMat.uniforms;
    u.stepScale.value = 1 / o.steps;
    u.densityScale.value = o.density;
    u.billow.value = o.billow;
    u.wisps.value = o.wisps;
    u.forward.value = o.forward;
    u.wind.value = o.wind;
    this.resolveMat.uniforms.smoothing.value = o.smoothing;
  }

  shadowsFrom(light: THREE.DirectionalLight) {
    this.shadowLight = light;
  }

  /** Draws the scene, with its clouds, to the screen (in place of renderer.render(scene, camera)). */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, dt = 1 / 60) {
    const r = this.renderer;
    r.getDrawingBufferSize(this.size);
    const w = this.size.x, h = this.size.y;
    if (this.sceneRT.width !== w || this.sceneRT.height !== h) this.sceneRT.setSize(w, h);
    const k = this.scale / r.getPixelRatio();
    const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
    if (this.cloudRT.width !== cw || this.cloudRT.height !== ch) {
      this.cloudRT.setSize(cw, ch);
      for (const h of this.history) h.setSize(cw, ch);
      this.fresh = true;
    }
    camera.updateMatrixWorld();

    const autoClear = r.autoClear, target = r.getRenderTarget();

    // 1. The solid world, to a target with its depth. (Its shadows made once a frame, here, not again for the see-through things.)
    if (r.shadowMap.enabled) { r.shadowMap.autoUpdate = false; r.shadowMap.needsUpdate = this.shadowsStale; this.shadowsStale = !this.shadowsKept; }
    // (Without three's flat fog: the haze is put on afterwards, by distance and by how lit each thing is, in step 4.)
    const fog = scene.fog;
    scene.fog = null;
    this.split(scene, true);
    r.setRenderTarget(this.sceneRT);
    r.autoClear = true;
    r.render(scene, camera);
    this.unsplit();
    scene.fog = fog;

    // 1b. Her own shadow's map: her alone, seen from the sun, close about her.
    const pl = this.player, playerOn = !!pl && pl.on;
    if (pl && playerOn) {
      for (const root of pl.roots) root.traverse((o) => o.layers.enable(PLAYER_LAYER));
      const pc = this.playerCam, dir = PLAYER_TMP.copy(this.sun).normalize();
      pc.up.set(0, 1, 0);
      if (Math.abs(dir.y) > 0.99) pc.up.set(0, 0, 1);
      pc.position.copy(pl.at).addScaledVector(dir, 40);
      pc.lookAt(pl.at);
      pc.updateMatrixWorld();
      pc.layers.set(PLAYER_LAYER);
      this.playerViewProj.multiplyMatrices(pc.projectionMatrix, pc.matrixWorldInverse);
      const bg = scene.background, f = scene.fog;
      scene.background = null; scene.fog = null;
      r.setRenderTarget(this.playerRT);
      r.render(scene, pc);
      scene.background = bg; scene.fog = f;
    }
    for (const m of [this.cloudMat, this.compositeMat]) {
      if (playerOn !== 'PLAYER_SHADOW' in m.defines) {
        if (playerOn) m.defines.PLAYER_SHADOW = ''; else delete m.defines.PLAYER_SHADOW;
        m.needsUpdate = true;
      }
      m.uniforms.tPlayer.value = this.playerRT.depthTexture;
      m.uniforms.playerViewProj.value.copy(this.playerViewProj);
    }
    this.compositeMat.uniforms.playerStrength.value = this.playerShadowStrength;
    this.compositeMat.uniforms.viewInv.value.copy(camera.matrixWorld);

    // 2. The clouds, against that depth (and in the buildings' shadows, where those reach).
    const u = this.cloudMat.uniforms;
    const shadow = this.shadowLight?.castShadow ? this.shadowLight.shadow : undefined;
    const shadowMap = shadow?.map?.depthTexture ?? null;
    if (!!shadowMap !== 'SHADOWS' in this.cloudMat.defines) {
      if (shadowMap) this.cloudMat.defines.SHADOWS = ''; else delete this.cloudMat.defines.SHADOWS;
      this.cloudMat.needsUpdate = true;
    }
    u.tShadow.value = shadowMap;
    if (shadow) u.shadowMatrix.value.copy(shadow.matrix);
    u.projInv.value.copy(camera.projectionMatrixInverse);
    u.viewInv.value.copy(camera.matrixWorld);
    u.camPos.value.setFromMatrixPosition(camera.matrixWorld);
    u.sunDir.value.copy(this.sun).normalize();
    u.time.value += dt;
    u.frame.value = this.frame++ % 1024;
    if (scene.fog instanceof THREE.Fog) {
      u.fogColour.value.copy(scene.fog.color);
      u.fogNear.value = scene.fog.near;
      u.fogFar.value = scene.fog.far;
    }
    this.quad.material = this.cloudMat;
    r.setRenderTarget(this.cloudRT);
    r.render(this.quadScene, this.quadCam);

    // 3. Averaged with the frames before (each moved to where it was on the screen then).
    const [prev, next] = this.frame % 2 ? this.history : [this.history[1], this.history[0]];
    const v = this.resolveMat.uniforms;
    v.tHist.value = prev.textures[0];
    v.tHistDist.value = prev.textures[1];
    v.projInv.value.copy(camera.projectionMatrixInverse);
    v.viewInv.value.copy(camera.matrixWorld);
    v.prevViewProj.value.copy(this.prevViewProj);
    v.camPos.value.setFromMatrixPosition(camera.matrixWorld);
    v.texel.value.set(1 / cw, 1 / ch);
    v.fresh.value = this.fresh ? 1 : 0;
    this.quad.material = this.resolveMat;
    r.setRenderTarget(next);
    r.render(this.quadScene, this.quadCam);
    this.prevViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.fresh = false;

    // 4. Both to the screen, with the depth of the world and the thick of the clouds.
    const c = this.compositeMat.uniforms;
    c.tClouds.value = next.textures[0];
    c.tCloudDist.value = next.textures[1];
    c.proj.value.copy(camera.projectionMatrix);
    c.projInv.value.copy(camera.projectionMatrixInverse);
    c.cloudSize.value.set(cw, ch);
    if (fog instanceof THREE.Fog) { c.hazeColour.value.copy(fog.color); c.hazeFar.value = fog.far; }
    c.sunView.value.copy(this.sun).normalize().transformDirection(camera.matrixWorldInverse);
    this.quad.material = this.compositeMat;
    r.setRenderTarget(target);
    r.autoClear = false;
    r.render(this.quadScene, this.quadCam);

    // 5. The see-through things, over them, tested against that depth.
    const bg = scene.background;
    scene.background = null;
    this.split(scene, false);
    r.render(scene, camera);
    this.unsplit();
    scene.background = bg;
    r.autoClear = autoClear;
  }

  /** Hides the see-through things (solid: true) or the solid ones (false), to draw the rest alone. */
  private split(scene: THREE.Scene, solid: boolean) {
    scene.traverseVisible((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!m) return;
      const seeThrough = Array.isArray(m) ? m.some((x) => x.transparent) : m.transparent;
      if (seeThrough === solid) this.hidden.push(o);
    });
    for (const o of this.hidden) o.visible = false;
  }

  private unsplit() {
    for (const o of this.hidden) o.visible = true;
    this.hidden.length = 0;
  }
}

const QUAD_VERT = /* glsl */ `
  in vec3 position;
  in vec2 uv;
  out vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const CLOUD_FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler3D;
  in vec2 vUv;
  uniform sampler2D tDepth;
  uniform sampler3D tCover, tShape, tDetail;
  #ifdef PLAYER_SHADOW
    uniform highp sampler2DShadow tPlayer;
    uniform mat4 playerViewProj;
    /** How much of the sun reaches p past her (1: all; off her map's edge, all), softened over a few of its texels. */
    float pastPlayer(vec3 p) {
      vec4 c = playerViewProj * vec4(p, 1.0);
      vec3 sc = c.xyz / c.w * 0.5 + 0.5;
      if (sc.x < 0.0 || sc.y < 0.0 || sc.x > 1.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
      float d = sc.z - 0.0012, o = 1.5 / 1024.0, lit = 0.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) lit += texture(tPlayer, vec3(sc.xy + vec2(x, y) * o, d));
      return lit / 9.0;
    }
  #endif
  #ifdef SHADOWS
    uniform highp sampler2DShadow tShadow;
    uniform mat4 shadowMatrix;
    /** How much of the sun reaches p past the buildings (1: all of it; off the shadow map's edge, all). */
    float pastBuildings(vec3 p) {
      vec4 c = shadowMatrix * vec4(p, 1.0);
      vec3 sc = c.xyz / c.w;
      if (sc.x < 0.0 || sc.y < 0.0 || sc.x > 1.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
      return texture(tShadow, vec3(sc.xy, sc.z - 0.0005));
    }
  #endif
  uniform vec3 boundsMin, boundsMax, camPos, sunDir, sunColour, skyColour, groundColour, fogColour, fogSun;
  uniform float fogSunAmount;
  uniform float floorLow, floorHigh;
  uniform mat4 projInv, viewInv;
  uniform float fogNear, fogFar, time, frame, saturation;
  uniform float densityScale, billow, wisps, forward, stepScale, wind;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;

  /** How thick cloud is, at 1 (per metre). */
  const float SIGMA = 0.07;

  /** How much cloud there could be at p: the world's clouds (from the map, inside its bounds), and the sea of it
   *  below, everywhere (a layer at the floor's height, its top and bottom soft), out to the horizon. */
  float coverAt(vec3 p) {
    vec3 uvw = (p - boundsMin) / (boundsMax - boundsMin);
    float c = all(greaterThanEqual(uvw, vec3(0.0))) && all(lessThanEqual(uvw, vec3(1.0))) ? texture(tCover, uvw).r : 0.0;
    if (floorHigh > 1e8) return c; // (no sea)
    float h = floorHigh - floorLow;
    float sea = smoothstep(floorLow, floorLow + 0.25 * h, p.y) * (1.0 - smoothstep(floorHigh - 0.35 * h, floorHigh, p.y));
    return max(c, sea * 0.85);
  }

  /** The cloud's density at p (0 to 1), given its coverage there; the fine wisps only if asked. */
  float density(vec3 p, float cov, bool fine) {
    vec3 drift = vec3(time * 3.0, 0.0, time * 1.2) * wind;
    float n = texture(tShape, (p + drift) / billow).r;
    // The coverage eaten into by the billows: thin coverage keeps only their tops.
    float d = clamp((n * 0.65 + 0.35 - (1.0 - cov)) / max(cov, 0.08), 0.0, 1.0);
    if (fine && d > 0.0 && d < 0.6) {
      float f = texture(tDetail, (p + drift * 1.5) / 150.0).r;
      float e = (1.0 - f) * wisps * (1.0 - d);
      d = clamp((d - e) / (1.0 - e + 1e-3), 0.0, 1.0);
    }
    return d;
  }

  /** Henyey-Greenstein, scaled so light scattered evenly every way is 1. */
  float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5); }

  /** Interleaved gradient noise: a dither that hides the steps' banding. */
  float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

  void main() {
    vec4 v = projInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = normalize((viewInv * vec4(v.xyz / v.w, 0.0)).xyz);
    // How far to the solid world.
    float depth = texture(tDepth, vUv).r;
    float sceneDist = 1e9;
    if (depth < 1.0) {
      vec4 vp = projInv * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      sceneDist = length(vp.xyz / vp.w);
    }
    // Where the ray's in the clouds' bounds.
    vec3 inv = 1.0 / dir;
    // (The bounds, widened sideways without end and down to the sea, which goes on past them.)
    vec3 lo = vec3(-1e6, min(boundsMin.y, floorLow), -1e6), hi = vec3(1e6, boundsMax.y, 1e6);
    vec3 t0 = (lo - camPos) * inv, t1 = (hi - camPos) * inv;
    vec3 tmin = min(t0, t1), tmax = max(t0, t1);
    float tIn = max(max(max(tmin.x, tmin.y), tmin.z), 0.0);
    float tOut = min(min(min(tmax.x, tmax.y), tmax.z), min(sceneDist, fogFar));
    // (Distances kept under half-float's largest, 65504: 6e4 is 'none'.)
    float sceneD = min(sceneDist, 6e4);
    outColour = vec4(0.0);
    outDist = vec4(6e4, sceneD, 0.0, 0.0);
    if (tIn >= tOut) return;

    float cosSun = dot(dir, sunDir);
    vec3 colour = vec3(0.0);
    float trans = 1.0, front = 6e4, onset = 6e4;
    // Each ray starts a different part of a step in, and differently each frame: the averaging over frames turns that into smoothness.
    // (Interleaved gradient noise moved on each frame, as Jimenez has it for temporal antialiasing: its values spread
    // evenly over a few frames at each pixel, so the averaging smooths them fastest.)
    float t = tIn + ign(gl_FragCoord.xy + 5.588238 * mod(frame, 64.0)) * min(clamp(tIn * 0.012, 10.0, 60.0) * stepScale, (tOut - tIn) * 0.5);
    for (int i = 0; i < 256; i++) {
      if (t >= tOut || trans < 0.02) break;
      // Small steps near, longer far off (where it's smaller on the screen).
      // (And never past the solid thing it ends on: so the few metres of cloud between the camera and her, or a
      // building it's in, are counted, and she's veiled in it as much as they are.)
      float dt = min(clamp(t * 0.012, 10.0, 60.0) * stepScale, tOut - t + 0.5);
      vec3 p = camPos + dir * (t + dt * 0.5);
      float cov = coverAt(p);
      if (cov < 0.01) { t += dt * 2.5; continue; } // (empty air: stride on)
      // (Far off, the fine wisps can't be seen and a shorter look towards the sun will do.)
      bool near = t < 3000.0;
      float d = density(p, cov, near);
      if (d > 0.002) {
        // (Right up to the camera, so in a cloud she and everything round her are in it too, partly hidden in its
        // colour; only the last couple of metres thinned, so the camera never sits in a solid wall of it.)
        // (And thinned away towards the draw distance, gone at it, as the world is: not left as a haze-coloured shape.)
        float sigma = SIGMA * densityScale * d * mix(0.3, 1.0, smoothstep(0.0, 6.0, t)) * (1.0 - smoothstep(fogFar * 0.6, fogFar, t));
        // (In the cloud, the air right round the camera thick with it, whatever its billows: so she, and a building
        // you're flying past, are partly filled with its colour, about a third at her distance, and things further
        // off mostly lost in it, as from inside a real one.)
        sigma += 0.05 * smoothstep(0.3, 0.8, cov) * (1.0 - smoothstep(10.0, 50.0, t)) * mix(0.3, 1.0, smoothstep(0.0, 4.0, t));
        // Towards the sun: how much cloud the light passes through to get here.
        float od = 0.0, s = 14.0, at = 0.0;
        int lightSteps = near ? 6 : 3;
        for (int j = 0; j < 6; j++) {
          if (j >= lightSteps) break;
          at += s;
          vec3 q = p + sunDir * at;
          od += density(q, coverAt(q), false) * s;
          s *= 2.0;
        }
        od *= SIGMA * densityScale;
        // Beer's law, and the light scattered on through it (fainter, further, less forward).
        float sunLight = 0.0, a = 1.0, b = 1.0, cc = 1.0;
        for (int o = 0; o < 3; o++) {
          sunLight += a * exp(-od * b) * mix(hg(cosSun, forward * cc), hg(cosSun, -0.25 * cc), 0.35);
          a *= 0.5; b *= 0.5; cc *= 0.5;
        }
        // (The "powder" look, as Schneider has it: where it's only just in from the sunlit side, less light has been
        // scattered round towards you yet, so crevices and edges on the sun's side read darker. Not looking into the sun.)
        float powder = clamp((1.0 - exp(-od * 2.0)) * 1.6, 0.0, 1.0);
        sunLight *= mix(1.0, powder, 0.5 * (1.0 - max(cosSun, 0.0)));
        #ifdef SHADOWS
          // In a building's shadow (a little light still comes in, scattered from the lit cloud round it).
          sunLight *= mix(0.15, 1.0, pastBuildings(p));
        #endif
        #ifdef PLAYER_SHADOW
          sunLight *= mix(0.15, 1.0, pastPlayer(p));
        #endif
        // The sky's light from above, less of it under more cloud; a little from the ground below.
        vec3 u1 = p + vec3(0.0, 50.0, 0.0), u2 = p + vec3(0.0, 160.0, 0.0);
        float odUp = (density(u1, coverAt(u1), false) * 50.0 + density(u2, coverAt(u2), false) * 110.0) * SIGMA * densityScale;
        vec3 ambient = skyColour * 0.6 * (0.45 + 0.55 * exp(-odUp * 0.6)) + groundColour * 0.3;
        vec3 S = sunColour * sunLight + ambient;
        // Into the haze with distance, as the world is.
        float toSun = max(dot(dir, sunDir), 0.0);
        S = mix(S, mix(fogColour, fogSun, min((0.4 * pow(toSun, 2.0) + 0.6 * pow(toSun, 10.0)) * fogSunAmount, 1.0)), smoothstep(fogNear, fogFar, t));
        // (Integrated over the step exactly, as Hillaire does.)
        float ext = exp(-sigma * dt);
        colour += trans * S * (1.0 - ext);
        trans *= ext;
        if (onset > 5e4 && trans < 0.97) onset = t;
        if (front > 5e4 && trans < 0.5) front = t;
      }
      t += dt;
    }
    // (Its brightest eased off rather than clipped, so sunlit tops keep their shape.)
    float alpha = 1.0 - trans;
    vec3 c = colour / max(alpha, 1e-4);
    c = 1.0 - exp(-c * 1.5);
    // (And its colour a little richer than the light alone makes it.)
    c = max(mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, saturation), 0.0);
    outColour = vec4(c * alpha, alpha);
    // (Where it starts to show, too: for the composite, at the edges of things.)
    outDist = vec4(front, sceneD, onset, 0.0);
  }`;

const RESOLVE_FRAG = /* glsl */ `
  precision highp float;
  in vec2 vUv;
  uniform sampler2D tCur, tCurDist, tHist, tHistDist;
  uniform mat4 projInv, viewInv, prevViewProj;
  uniform vec3 camPos;
  uniform vec2 texel;
  uniform float fresh, smoothing;
  layout(location = 0) out vec4 outColour;
  layout(location = 1) out vec4 outDist;

  void main() {
    vec4 cur = texture(tCur, vUv);
    vec4 dd = texture(tCurDist, vUv);
    // What this frame's neighbours span (their mean, give or take): last frame's is held to that, so nothing that's moved smears.
    vec4 m1 = vec4(0.0), m2 = vec4(0.0);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 c = texture(tCur, vUv + vec2(x, y) * texel);
      m1 += c; m2 += c * c;
    }
    m1 /= 9.0; m2 /= 9.0;
    vec4 sd = sqrt(max(m2 - m1 * m1, 0.0));
    // Where this was on the screen last frame: the cloud's front, or if none, whatever's behind (the sky taken as far).
    vec4 v = projInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = normalize((viewInv * vec4(v.xyz / v.w, 0.0)).xyz);
    float dist = dd.x < 5e4 ? dd.x : min(dd.y, 2e4);
    vec4 pc = prevViewProj * vec4(camPos + dir * dist, 1.0);
    vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
    float onScreen = pc.w > 0.0 && puv.x >= 0.0 && puv.y >= 0.0 && puv.x <= 1.0 && puv.y <= 1.0 ? 1.0 : 0.0;
    vec4 hist = clamp(texture(tHist, puv), m1 - sd * 1.5, m1 + sd * 1.5);
    // (This frame's own, half its neighbours' mean: less of its grain to the average, and clouds are soft anyway.)
    cur = mix(cur, m1, 0.5);
    // (Where something solid has moved across it since, last frame's is no good there.)
    float hd = texture(tHistDist, puv).y;
    float same = 1.0 - smoothstep(0.05, 0.25, abs(hd - dd.y) / max(min(hd, dd.y), 1.0));
    float keep = onScreen * same * (1.0 - fresh);
    outColour = mix(cur, hist, keep * smoothing);
    outDist = dd;
  }`;

const COMPOSITE_FRAG = /* glsl */ `
  precision highp float;
  in vec2 vUv;
  uniform sampler2D tScene, tDepth, tClouds, tCloudDist;
  uniform mat4 viewInv;
  uniform float playerStrength;
  #ifdef PLAYER_SHADOW
    uniform highp sampler2DShadow tPlayer;
    uniform mat4 playerViewProj;
    /** How much of the sun reaches p past her (1: all; off her map's edge, all), softened over a few of its texels. */
    float pastPlayer(vec3 p) {
      vec4 c = playerViewProj * vec4(p, 1.0);
      vec3 sc = c.xyz / c.w * 0.5 + 0.5;
      if (sc.x < 0.0 || sc.y < 0.0 || sc.x > 1.0 || sc.y > 1.0 || sc.z > 1.0) return 1.0;
      float d = sc.z - 0.0012, o = 1.5 / 1024.0, lit = 0.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) lit += texture(tPlayer, vec3(sc.xy + vec2(x, y) * o, d));
      return lit / 9.0;
    }
  #endif
  uniform mat4 proj, projInv;
  uniform vec3 hazeColour, hazeSun, sunView;
  uniform float hazeSunAmount;
  uniform float shadeHalf, litHalf, hazeFar;
  uniform vec2 cloudSize;
  layout(location = 0) out vec4 outColour;

  vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

  void main() {
    vec3 scene = texture(tScene, vUv).rgb;
    float depth = texture(tDepth, vUv).r;
    vec4 vp = projInv * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    float here = depth < 1.0 ? min(length(vp.xyz / vp.w), 6e4) : 6e4;
    // The clouds, up from their lower resolution: the four nearest of theirs, each counted by how near it is and how
    // near the depth it was drawn against is to this pixel's (so the edge of something in front of a cloud stays sharp).
    vec2 p = vUv * cloudSize - 0.5, b = floor(p), f = p - b;
    vec4 cl = vec4(0.0);
    float sum = 0.0, front = 6e4, best = -1.0, bestFront = 6e4;
    vec4 bestCl = vec4(0.0);
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
      ivec2 c = clamp(ivec2(b) + ivec2(i, j), ivec2(0), ivec2(cloudSize) - 1);
      vec4 col = texelFetch(tClouds, c, 0), dd = texelFetch(tCloudDist, c, 0);
      float wb = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y);
      float wd = exp(-abs(dd.y - here) / max(min(dd.y, here), 1.0) * 25.0);
      // (One drawn past this pixel's surface, against something further behind (the sky past a building's edge):
      // what it has in front of this surface is still known. Where its cloud's front is past the surface, its
      // cloud is mostly behind this: counted only as far as it had built up by this surface (roughly, from where it
      // starts to show to its front), not as a bright rim round every building. Where its front is before the
      // surface, it's the same cloud. Either way as good as one drawn here.)
      if (dd.y > here * 1.02) {
        // (Its front, or if it never got thick, where it ended: the far end of the stretch it built up over.)
        float far_ = min(dd.x, dd.y);
        if (dd.x > here) col *= clamp((here - dd.z) / max(far_ - dd.z, 1.0), 0.0, 1.0);
        wd = 1.0;
      }
      float w = wb * wd;
      cl += col * w; sum += w;
      front = min(front, dd.x);
      if (wd > best) { best = wd; bestCl = col; bestFront = dd.x; }
    }
    cl = sum > 1e-4 ? cl / sum : bestCl;
    // The air between: the world going to the sky's colour with distance (aerial perspective). As a painter has it,
    // not all at one rate: the shade goes first (the light the air scatters in is plain against a dark, lost against
    // a bright), the lit sides hold their value much further. Each part of the way to the sky halves what's left
    // (as haze does: exponential), all gone by the draw distance. A little brighter and warmer towards the sun.
    // (A pixel on the edge of something against the sky has its colour part that thing's, but its depth may be the
    // sky's: hazed as far as the nearest thing round it, or it's left a dark rim round every far building and
    // a speck in every window hole.)
    // Her shadow on whatever's behind her from the sun: the sun's share of its light taken off.
    #ifdef PLAYER_SHADOW
      if (depth < 1.0) {
        vec4 wp = projInv * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
        vec3 world = (viewInv * vec4(wp.xyz / wp.w, 1.0)).xyz;
        scene *= mix(1.0 - playerStrength, 1.0, pastPlayer(world));
      }
    #endif
    float hazeDepth = depth, hazeAt = here;
    if (depth >= 1.0) {
      ivec2 px = ivec2(gl_FragCoord.xy);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) hazeDepth = min(hazeDepth, texelFetch(tDepth, px + ivec2(x, y), 0).r);
      if (hazeDepth < 1.0) {
        vec4 hp = projInv * vec4(vUv * 2.0 - 1.0, hazeDepth * 2.0 - 1.0, 1.0);
        hazeAt = min(length(hp.xyz / hp.w), 6e4);
      }
    }
    if (hazeDepth < 1.0) {
      float lum = dot(scene, vec3(0.2126, 0.7152, 0.0722));
      float half_ = mix(shadeHalf, litHalf, smoothstep(0.04, 0.4, lum));
      if (depth >= 1.0) half_ = shadeHalf; // (an edge: the sky in it would count it as lit)
      float keep = exp2(-max(hazeAt - 100.0, 0.0) / half_) * (1.0 - smoothstep(hazeFar * 0.7, hazeFar, hazeAt));
      vec4 rv = projInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
      float toSun = max(dot(normalize(rv.xyz / rv.w), sunView), 0.0);
      vec3 haze = mix(hazeColour, hazeSun, min((0.4 * pow(toSun, 2.0) + 0.6 * pow(toSun, 10.0)) * hazeSunAmount, 1.0));
      scene = mix(haze, scene, keep);
    }
    vec3 col = scene * (1.0 - cl.a) + cl.rgb;
    // Where the cloud is thick enough to hide what's behind, its own depth (where it's nearer than the world).
    if (cl.a > 0.5 && front < 5e4) {
      vec4 v = projInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
      vec3 ray = normalize(v.xyz / v.w);
      vec4 clip = proj * vec4(ray * front, 1.0);
      depth = min(depth, clip.z / clip.w * 0.5 + 0.5);
    }
    gl_FragDepth = depth;
    outColour = vec4(toSRGB(max(col, 0.0)), 1.0);
  }`;

/**
 * The coverage map: each cloud box as a cumulus (an ellipsoid's top half
 * over its footprint, rounded off quickly below a flat base) or a lens (an
 * ellipsoid as thin as its box), soft-edged,
 * the most of any box at each point. Its bounds take them all in, with room.
 */
function coverage(boxes: readonly Cloud[]) {
  const min = new THREE.Vector3(Infinity, Infinity, Infinity), max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const shapes = boxes.map((b) => {
    const w = b.max[0] - b.min[0], h = b.max[1] - b.min[1], d = b.max[2] - b.min[2];
    const lens = b.shape === 'lens';
    // (A heap's height at least near half its breadth, rounded up over a flat base; a lens as thin as its box, rounded above and below.)
    const tall = lens ? h : Math.max(h, 0.45 * Math.min(w, d));
    const s = { cx: (b.min[0] + b.max[0]) / 2, cz: (b.min[2] + b.max[2]) / 2, rx: w * 0.6, rz: d * 0.6, base: b.min[1], tall, lens };
    min.min(new THREE.Vector3(s.cx - s.rx, s.base - tall * 0.3, s.cz - s.rz));
    max.max(new THREE.Vector3(s.cx + s.rx, s.base + tall * 1.1, s.cz + s.rz));
    return s;
  });
  min.subScalar(120);
  max.addScalar(120);
  const size = max.clone().sub(min);
  const vox = new THREE.Vector3(size.x / CX, size.y / CY, size.z / CZ);
  const data = new Uint8Array(CX * CY * CZ);
  for (const s of shapes) {
    const i0 = Math.max(0, Math.floor((s.cx - s.rx - min.x) / vox.x)), i1 = Math.min(CX - 1, Math.ceil((s.cx + s.rx - min.x) / vox.x));
    const k0 = Math.max(0, Math.floor((s.cz - s.rz - min.z) / vox.z)), k1 = Math.min(CZ - 1, Math.ceil((s.cz + s.rz - min.z) / vox.z));
    const j0 = Math.max(0, Math.floor((s.base - s.tall * 0.3 - min.y) / vox.y)), j1 = Math.min(CY - 1, Math.ceil((s.base + s.tall * 1.1 - min.y) / vox.y));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = min.x + (i + 0.5) * vox.x, y = min.y + (j + 0.5) * vox.y, z = min.z + (k + 0.5) * vox.z;
      const rho2 = ((x - s.cx) / s.rx) ** 2 + ((z - s.cz) / s.rz) ** 2;
      const yy = (y - s.base) / s.tall;
      const q = s.lens ? rho2 + ((yy - 0.5) / 0.6) ** 2 : rho2 + (yy < 0 ? (yy / 0.25) ** 2 : yy * yy);
      const c = 1 - smoothstep(0.3, 1.0, q);
      if (c <= 0) continue;
      const o = (k * CY + j) * CX + i, v = Math.round(c * 255);
      if (v > data[o]) data[o] = v;
    }
  }
  const cover = new THREE.Data3DTexture(data, CX, CY, CZ);
  cover.format = THREE.RedFormat;
  cover.minFilter = cover.magFilter = THREE.LinearFilter;
  cover.wrapS = cover.wrapT = cover.wrapR = THREE.ClampToEdgeWrapping;
  cover.unpackAlignment = 1;
  cover.needsUpdate = true;
  return { cover, min, max };
}

/**
 * Tiling billowy noise: inverted Worley (1 near a random point in each cell,
 * falling away between them) at a few frequencies, summed. N³ voxels; `cells`
 * across the tile for each octave, weighted by `weights`.
 */
function worleyTexture(N: number, cells: number[], weights: number[], seed: number) {
  const out = new Float32Array(N * N * N);
  cells.forEach((C, octave) => {
    const rnd = random(seed + octave * 101);
    const pts = new Float32Array(C * C * C * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = rnd();
    for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const px = ((x + 0.5) / N) * C, py = ((y + 0.5) / N) * C, pz = ((z + 0.5) / N) * C;
      const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
      let best = 9;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx, iy = cy + dy, iz = cz + dz;
        const wx = ((ix % C) + C) % C, wy = ((iy % C) + C) % C, wz = ((iz % C) + C) % C;
        const o = ((wz * C + wy) * C + wx) * 3;
        const qx = ix + pts[o] - px, qy = iy + pts[o + 1] - py, qz = iz + pts[o + 2] - pz;
        const d = qx * qx + qy * qy + qz * qz;
        if (d < best) best = d;
      }
      out[(z * N + y) * N + x] += weights[octave] * (1 - Math.min(1, Math.sqrt(best)));
    }
  });
  let lo = Infinity, hi = -Infinity;
  for (const v of out) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const data = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) data[i] = Math.round(((out[i] - lo) / (hi - lo)) * 255);
  const tex = new THREE.Data3DTexture(data, N, N, N);
  tex.format = THREE.RedFormat;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

const PLAYER_TMP = new THREE.Vector3();

function smoothstep(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
