import { layout } from './mobile';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Four tiles share one comparison sampler. Fey keeps her original 8 m
// square. The other three cover the robots out to their 320 m draw limit.
export const SOLDIER_LAYER = 10;
export const PLAYER_LAYER = 7;
export const PLAYER_STENCIL = 1;
export const CHARCOAL_STENCIL = 2;
export const FISH_STENCIL = 3;
const SCENERY_STENCIL = 4;
// Soar2 resolves the garden bit to blue and the charcoal tag to green.
// Fey belongs to both passes and retains the cyan mask.
export const GARDEN_STENCIL = 8;
export const FIGURE_STENCIL = CHARCOAL_STENCIL | GARDEN_STENCIL;
// Reuse the same three mask draws. Yellow plus blue is the white
// silhouette of a moving NPC, distinct from the cyan player.
export const NPC_STENCIL = PLAYER_STENCIL | GARDEN_STENCIL;

/** Draw after concrete so only visible samples retain their depth for the pencil. A separate
 * value keeps this scenery out of the actor masks in CloudShadowEffect. */
export function maskBuildingLines(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>, stencilRef = SCENERY_STENCIL) {
  mesh.renderOrder = 1;
  mesh.material.stencilWrite = true;
  mesh.material.stencilRef = stencilRef;
  mesh.material.stencilZPass = THREE.ReplaceStencilOp;
}

const TILE = layout ? 512 : 1024, SIZE = 2 * TILE;
const REACH = 14, STEP = 5, DEPTH = 800;

export const actorTile = TILE;
export function soldierCamera() {
  return new THREE.OrthographicCamera(-REACH, REACH, REACH, -REACH, 0, DEPTH);
}

export function positionSoldierCamera(cam: THREE.OrthographicCamera, centre: THREE.Vector3, eye: THREE.Vector3, sun: THREE.Vector3) {
  // Rotate into the sun's frame and snap to a whole far texel. Each
  // smaller tile has an integer number of texels per far texel.
  cam.up.set(0, 1, 0);
  if (Math.abs(sun.y) > 0.99) cam.up.set(0, 0, 1);
  cam.position.copy(sun).multiplyScalar(DEPTH / 2);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  const unit = 2 * REACH * STEP * STEP / TILE;
  const c = centre.copy(eye).applyMatrix4(cam.matrixWorldInverse);
  c.x = Math.round(c.x / unit) * unit;
  c.y = Math.round(c.y / unit) * unit;
  cam.position.add(c.applyMatrix4(cam.matrixWorld));
  cam.updateMatrixWorld();
}

export class ActorShadows {
  readonly target = new THREE.WebGLRenderTarget(SIZE, SIZE, {
    depthTexture: new THREE.DepthTexture(SIZE, SIZE, THREE.FloatType),
  });
  readonly soldierViewProj = new THREE.Matrix4();
  private camera = soldierCamera();
  private playerDepth = new THREE.MeshBasicMaterial({ colorWrite: false });
  private readonly batched = new WeakSet<THREE.Object3D>();
  private depth = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  private centre = new THREE.Vector3();

  constructor(renderer: Pick<THREE.WebGLRenderer, 'initRenderTarget'>) {
    const t = this.target.depthTexture!;
    t.compareFunction = THREE.LessEqualCompare;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    // The sampler must be complete even when shadows start off.
    renderer.initRenderTarget(this.target);
    this.camera.layers.set(SOLDIER_LAYER);
  }

  /** Fey's textured parts are always worn together. The depth atlas
   * needs only one copy of the skinning inputs, with no material splits.
   * Leave independent transforms, cutouts and morph targets alone. */
  batchPlayer(root: THREE.Object3D) {
    const parts: THREE.SkinnedMesh[] = [];
    root.traverse(o => {
      if (!(o instanceof THREE.SkinnedMesh) || !o.parent || !o.visible || this.batched.has(o) || o.layers.isEnabled(PLAYER_LAYER)) return;
      const m = o.material;
      if (Array.isArray(m) || m.transparent || m.alphaTest || m.side !== THREE.FrontSide) return;
      if (!o.geometry.index || o.geometry.drawRange.start || o.geometry.drawRange.count !== Infinity || o.morphTargetInfluences) return;
      const first = parts[0];
      if (first && (o.parent !== first.parent || o.skeleton !== first.skeleton ||
          o.bindMode !== first.bindMode || !o.bindMatrix.equals(first.bindMatrix) ||
          !o.position.equals(first.position) || !o.quaternion.equals(first.quaternion) || !o.scale.equals(first.scale))) return;
      parts.push(o);
    });
    if (parts.length < 2) return;
    const geometry = mergeGeometries(parts.map(({ geometry }) => {
      const skin = new THREE.BufferGeometry().setIndex(geometry.index);
      for (const name of ['position', 'skinIndex', 'skinWeight']) skin.setAttribute(name, geometry.getAttribute(name));
      return skin;
    }));
    if (!geometry) return;
    // This merged skin has no vertex normals. Keep its program separate
    // from the atlas override used by the bow and the unmerged clothing.
    // Otherwise the first pose after drawing the bow can recompile the skin.
    const depth = this.playerDepth.clone();
    depth.allowOverride = false;
    const first = parts[0], caster = new THREE.SkinnedMesh(geometry, depth);
    caster.position.copy(first.position);
    caster.quaternion.copy(first.quaternion);
    caster.scale.copy(first.scale);
    caster.bindMode = first.bindMode;
    caster.bind(first.skeleton, first.bindMatrix);
    caster.layers.set(PLAYER_LAYER);
    caster.frustumCulled = false;
    first.parent!.add(caster);
    for (const part of parts) {
      part.layers.disable(PLAYER_LAYER);
      this.batched.add(part);
    }
  }

  includePlayerPart(o: THREE.Object3D) {
    if (!this.batched.has(o)) o.layers.enable(PLAYER_LAYER);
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
      scene.overrideMaterial = this.playerDepth;
      r.render(scene, player);
      if (!soldiers) return;

      const cam = this.camera;
      positionSoldierCamera(cam, this.centre, eye, sun);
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
  // The distant haze deliberately softens the shadow maps. Close to
  // the eye let opaque casters stop the whole key, even at low sun.
  // Keep the shadow control and the partial coverage of penumbrae.
  float nearShadowStrength(float strength, float distanceM) {
    float local = 1. - smoothstep(24., 96., distanceM);
    return mix(strength, 1., local * smoothstep(0.40, 0.90, strength));
  }

  uniform highp sampler2DShadow tPlayer;
  uniform mat4 playerViewProj, soldierViewProj;
  uniform float playerOn, playerBias, soldiersOn, sunShare;
  #ifndef SOAR_CAST_RECEIVER
  uniform sampler2D tActorMask;
  uniform highp sampler2DShadow tCityNear, tCityWide;
  uniform mat4 cityNearMatrix, cityWideMatrix;
  uniform float cityNearBias, cityNearNormalBias, cityWideBias;
  uniform bool cityNearOn, cityWideOn;

  // The cloud pass needs the remaining sunlight for its shadow tint.
  float cityVisibility(vec3 p, vec3 n) {
    if (cityNearOn) {
      vec3 sc = (cityNearMatrix * vec4(p + n * cityNearNormalBias, 1.0)).xyz;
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

  // Seven texels (5.5 cm) give the wash a similar width to the close
  // building filter. Pair neighbouring comparisons for sixteen taps.
  float playerLight(vec3 p) {
    vec3 sc = p * 0.5 + 0.5;
    if (any(lessThan(sc, vec3(0.0))) || any(greaterThan(sc, vec3(1.0)))) return 1.0;
    float size = float(textureSize(tPlayer, 0).x);
    vec2 centre = clamp(sc.xy * (0.5 * size), 3.5, 0.5 * size - 3.5);
    vec2 f = fract(centre - 0.5);
    vec4 wx = vec4(2.0 - f.x, 2.0, 2.0, 1.0 + f.x);
    vec4 wy = vec4(2.0 - f.y, 2.0, 2.0, 1.0 + f.y);
    vec4 offsets = vec4(-3.0, -1.0, 1.0, 3.0);
    vec4 u = (centre.x - f.x + offsets + vec4(1.0, 1.0, 1.0, f.x) / wx) / size;
    vec4 v = (centre.y - f.y + offsets + vec4(1.0, 1.0, 1.0, f.y) / wy) / size;
    float lit = 0.0;
    for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++)
      lit += wx[x] * wy[y] * texture(tPlayer, vec3(u[x], v[y], sc.z - playerBias));
    return lit / 49.0;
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
  float pastSoldiers(vec3 p) {
    if (soldiersOn < 0.5) return 1.0;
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
    return crew;
  }
  float pastActors(vec3 p) {
    if (playerOn < 0.5) return 1.0;
    return min(playerLight((playerViewProj * vec4(p, 1.0)).xyz), pastSoldiers(p));
  }
`;
