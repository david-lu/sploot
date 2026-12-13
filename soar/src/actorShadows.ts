import * as THREE from 'three';

// Four tiles share one comparison sampler. Nessa keeps her original 8 m
// square. The other three cover the robots out to their 320 m draw limit.
export const SOLDIER_LAYER = 10;
export const PLAYER_STENCIL = 1;
const TILE = 1024, SIZE = 2 * TILE;
const REACH = 14, STEP = 5, DEPTH = 800;

export class ActorShadows {
  readonly target = new THREE.WebGLRenderTarget(SIZE, SIZE, {
    depthTexture: new THREE.DepthTexture(SIZE, SIZE, THREE.FloatType),
  });
  readonly soldierViewProj = new THREE.Matrix4();
  private camera = new THREE.OrthographicCamera(-REACH, REACH, REACH, -REACH, 0, DEPTH);
  private depth = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  private centre = new THREE.Vector3();

  constructor(renderer: THREE.WebGLRenderer) {
    const t = this.target.depthTexture!;
    t.compareFunction = THREE.LessEqualCompare;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    // The sampler must be complete even when shadows start off.
    renderer.initRenderTarget(this.target);
    this.camera.layers.set(SOLDIER_LAYER);
  }

  draw(r: THREE.WebGLRenderer, scene: THREE.Scene, player: THREE.Camera, soldiers: boolean, eye: THREE.Vector3, sun: THREE.Vector3) {
    const bg = scene.background, fog = scene.fog, override = scene.overrideMaterial;
    const auto = r.autoClear, refresh = r.shadowMap.needsUpdate;
    // The world pass still owns the cached building maps. Never bake a
    // moving character into them or consume a pending city refresh here.
    r.autoClear = false;
    r.shadowMap.needsUpdate = false;
    scene.background = null;
    scene.fog = null;
    const rt = this.target;
    try {
      rt.viewport.set(0, 0, TILE, TILE);
      r.setRenderTarget(rt);
      r.clearDepth();
      r.render(scene, player);
      if (!soldiers) return;

      // Rotate into the sun's frame and snap to a whole far texel. Each
      // smaller tile has an integer number of texels per far texel.
      const cam = this.camera;
      cam.up.set(0, 1, 0);
      if (Math.abs(sun.y) > 0.99) cam.up.set(0, 0, 1);
      cam.position.copy(sun).multiplyScalar(DEPTH / 2);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld();
      const unit = 2 * REACH * STEP * STEP / TILE;
      const c = this.centre.copy(eye).applyMatrix4(cam.matrixWorldInverse);
      c.x = Math.round(c.x / unit) * unit;
      c.y = Math.round(c.y / unit) * unit;
      cam.position.add(c.applyMatrix4(cam.matrixWorld));
      cam.updateMatrixWorld();
      scene.overrideMaterial = this.depth;
      for (let i = 0; i < 3; i++) {
        cam.zoom = STEP ** -i;
        cam.updateProjectionMatrix();
        if (i === 0) this.soldierViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        rt.viewport.set(i === 1 ? 0 : TILE, i === 0 ? 0 : TILE, TILE, TILE);
        r.setRenderTarget(rt);
        r.render(scene, cam);
      }
    } finally {
      r.setRenderTarget(null);
      scene.overrideMaterial = override;
      scene.background = bg;
      scene.fog = fog;
      r.shadowMap.needsUpdate = refresh;
      r.autoClear = auto;
    }
  }
}

export const ACTOR_SHADOW_GLSL = /* glsl */ `
  uniform highp sampler2DShadow tPlayer;
  uniform mat4 playerViewProj, soldierViewProj;
  uniform float playerOn, playerBias, soldiersOn, sunShare;
  #ifndef SOAR_CITY_SURFACE
  uniform sampler2D tPlayerMask;
  uniform highp sampler2DShadow tCityNear, tCityWide;
  uniform mat4 cityNearMatrix, cityWideMatrix;
  uniform float cityNearBias, cityWideBias;
  uniform bool cityNearOn, cityWideOn;

  // The actor atlas only knows the caster. A floor behind a roof has
  // already lost its sunlight, so don't stamp a second silhouette there.
  float cityVisibility(vec3 p) {
    if (cityNearOn) {
      vec3 sc = (cityNearMatrix * vec4(p, 1.0)).xyz;
      if (all(greaterThan(sc, vec3(0.0))) && all(lessThan(sc, vec3(1.0))))
        return texture(tCityNear, vec3(sc.xy, sc.z + cityNearBias));
    }
    if (cityWideOn) {
      vec3 sc = (cityWideMatrix * vec4(p, 1.0)).xyz;
      if (all(greaterThan(sc, vec3(0.0))) && all(lessThan(sc, vec3(1.0))))
        return texture(tCityWide, vec3(sc.xy, sc.z + cityWideBias));
    }
    return 1.0;
  }
  #endif

  // Five contiguous texels per axis, with fractional coverage at both
  // ends. Pair adjacent comparisons in hardware for nine taps in total.
  float playerLight(vec3 p) {
    vec3 sc = p * 0.5 + 0.5;
    if (any(lessThan(sc, vec3(0.0))) || any(greaterThan(sc, vec3(1.0)))) return 1.0;
    // The character shader already shades her face and clothing. Skip her
    // own projection here, leaving other figures free to shadow her.
    #ifndef SOAR_CITY_SURFACE
      if (texelFetch(tPlayerMask, ivec2(gl_FragCoord.xy), 0).r > 0.5) return 1.0;
    #endif
    float size = float(textureSize(tPlayer, 0).x);
    vec2 centre = clamp(sc.xy * (0.5 * size), 2.5, 0.5 * size - 2.5);
    vec2 f = fract(centre - 0.5);
    vec3 wx = vec3(2.0 - f.x, 2.0, 1.0 + f.x);
    vec3 wy = vec3(2.0 - f.y, 2.0, 1.0 + f.y);
    vec3 offsets = vec3(-2.0, 0.0, 2.0);
    vec3 u = (centre.x - f.x + offsets + vec3(1.0, 1.0, f.x) / wx) / size;
    vec3 v = (centre.y - f.y + offsets + vec3(1.0, 1.0, f.y) / wy) / size;
    float lit = 0.0;
    for (int y = 0; y < 3; y++) for (int x = 0; x < 3; x++)
      lit += wx[x] * wy[y] * texture(tPlayer, vec3(u[x], v[y], sc.z - playerBias));
    return lit / 25.0;
  }

  // Coordinates in a tile run from -1 to 1. Keep the filter inside it.
  float soldierLight(vec3 p, vec2 tile, float bias, float spread) {
    vec3 sc = p * 0.5 + 0.5;
    if (any(lessThan(sc, vec3(0.0))) || any(greaterThan(sc, vec3(1.0)))) return 1.0;
    float pixel = 1.0 / float(textureSize(tPlayer, 0).x);
    vec2 uv = tile + clamp(sc.xy * 0.5, vec2(2.0 * pixel), vec2(0.5 - 2.0 * pixel));
    float d = sc.z - bias;
    if (spread == 0.0) return texture(tPlayer, vec3(uv, d));
    float lit = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
      lit += texture(tPlayer, vec3(uv + vec2(x, y) * pixel * spread, d));
    return lit / 9.0;
  }
  float pastActors(vec3 p) {
    if (playerOn < 0.5) return 1.0;
    float light = playerLight((playerViewProj * vec4(p, 1.0)).xyz);
    if (soldiersOn < 0.5) return light;
    vec3 s = (soldierViewProj * vec4(p, 1.0)).xyz;
    float extent = max(abs(s.x), abs(s.y));
    float crew;
    if (extent < 0.99) {
      crew = soldierLight(s, vec2(0.5, 0.0), 0.045 / ${DEPTH}.0, 0.75);
    } else if (extent < ${STEP}.0 * 0.99) {
      s.xy /= ${STEP}.0;
      crew = soldierLight(s, vec2(0.0, 0.5), 0.105 / ${DEPTH}.0, 0.0);
    } else {
      s.xy /= ${STEP * STEP}.0;
      crew = soldierLight(s, vec2(0.5), 0.32 / ${DEPTH}.0, 0.0);
    }
    return min(light, crew);
  }
`;
