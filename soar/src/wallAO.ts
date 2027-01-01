import * as THREE from 'three';

// GBA hold the nearest perpendicular surfaces. Offsets from the cell centre
// retain sub-cell precision at the base of a wall. Zero means open space.
export const CELL_STEPS = 16;

const DEFAULT_PIGMENT = 'Neutral';
export const WALL_AO = {
  wallAO: 'Painted', wallStrength: 0.9, wallReach: 1.32, wallBrush: 1.36, wallBrushSize: 1.85, wallPigment: DEFAULT_PIGMENT,
};
export const WALL_MODES = ['Off', 'Smooth', 'Painted'];
// Relative absorption of RGB in linear light. Concentrated paint in a
// narrow contact tends toward neutral even with a strongly coloured wash.
export const PIGMENTS = {
  Indigo: [1.32, 1, 0.56], Viridian: [1.45, 0.79, 0.85], 'Burnt sienna': [0.56, 1.21, 1.51],
  Violet: [1.04, 1.27, 0.53], Neutral: [1, 1, 1],
};

export class WallAO {
  readonly wallMode = new THREE.Uniform(2);
  readonly wallStrength = new THREE.Uniform(WALL_AO.wallStrength);
  readonly wallReach = new THREE.Uniform(WALL_AO.wallReach);
  readonly wallBrush = new THREE.Uniform(WALL_AO.wallBrush);
  readonly wallBrushSize = new THREE.Uniform(WALL_AO.wallBrushSize);
  readonly wallDye = new THREE.Uniform(new THREE.Vector3().fromArray(PIGMENTS[DEFAULT_PIGMENT]));
  readonly wallMask = new THREE.Uniform(false);
  readonly wallGray = new THREE.Uniform(false);

  set(settings: typeof WALL_AO) {
    this.wallMode.value = Math.max(0, WALL_MODES.indexOf(settings.wallAO));
    this.wallStrength.value = settings.wallStrength;
    this.wallReach.value = settings.wallReach;
    this.wallBrush.value = settings.wallBrush;
    this.wallBrushSize.value = settings.wallBrushSize;
    const dye = Object.hasOwn(PIGMENTS, settings.wallPigment) ? settings.wallPigment as keyof typeof PIGMENTS : DEFAULT_PIGMENT;
    this.wallDye.value.fromArray(PIGMENTS[dye]);
  }
}

export const WALL_AO_GLSL = /* glsl */ `
  uniform int wallMode;
  uniform float wallStrength, wallReach, wallBrush, wallBrushSize;
  uniform vec3 wallDye;
  uniform bool wallMask, wallGray;

  // A floor or wall can be much thinner than a cell. Choose the closer
  // plane from neighbouring cells before filtering *along* the joint.
  vec2 wallPlane(ivec3 cell, vec3 p, vec3 u, vec3 v) {
    vec3 planes = texelFetch(tShelter, cell, 0).gba * 255.;
    vec3 offset = (planes - 128.) / ${CELL_STEPS}.0 + (vec3(cell) + 0.5 - p);
    // Keep the side of the joint for Soar2's diffuse return. Empty cells
    // are outside the reach of both the paint and the reflected light.
    vec3 dist = mix(vec3(100.), offset, step(vec3(0.5), planes));
    return vec2(dot(dist, u), dot(dist, v));
  }
  float nearerPlane(float a, float b) {
    return abs(a) < abs(b) ? a : b;
  }
  #ifdef CONCRETE_RELIEF
    // Signed distances to the two perpendicular reflectors in building
    // coordinates. The receiver's own axis and missing planes stay clear.
    vec3 adjacentPlanes = vec3(0.), adjacentWeight = vec3(0.);
  #endif
  float joinDistance(float a, float b, float t, float width) {
    // A missing neighbour indicates the end of the joint, as at a door.
    return mix(min(abs(a) * width, wallReach), min(abs(b) * width, wallReach), smoothstep(0., 1., t));
  }

  // Sample just out into the room. Only obstacles perpendicular to the
  // receiver count. The signed offset puts the joint at its actual height
  // even if a storey is stretched, or the sill is thinner than one cell.
  vec3 wallDistances(vec3 face) {
    ivec3 dims = textureSize(tShelter, 0);
    vec3 point = vShelter * vec3(dims);
    vec3 u = abs(face.yzx), v = abs(face.zxy);
    vec3 sampleAt = point + 0.51 * face - 0.5 * (u + v);
    // Clamp tangent samples at a broken rim. Never extend a sill through
    // the back of a wall by clamping along the outward normal.
    if (any(lessThan(sampleAt * abs(face), vec3(0.))) ||
        any(greaterThanEqual(sampleAt * abs(face), vec3(dims)))) return vec3(100.);
    sampleAt = clamp(sampleAt, vec3(0.), vec3(dims) - 1.001 * (u + v));
    ivec3 cell = ivec3(floor(sampleAt));
    vec2 a = wallPlane(cell, point, u, v);
    vec2 b = wallPlane(cell + ivec3(u), point, u, v);
    vec2 c = wallPlane(cell + ivec3(v), point, u, v);
    vec2 e = wallPlane(cell + ivec3(u + v), point, u, v);
    vec3 fraction = fract(sampleAt), sizeM = vWallExtent / vec3(dims);
    float u0 = nearerPlane(a.x, b.x), u1 = nearerPlane(c.x, e.x);
    float v0 = nearerPlane(a.y, c.y), v1 = nearerPlane(b.y, e.y);
    float du = joinDistance(u0, u1, dot(fraction, v), dot(sizeM, u));
    float dv = joinDistance(v0, v1, dot(fraction, u), dot(sizeM, v));
    #ifdef CONCRETE_RELIEF
      // Use the real plane for the light-map lookup. Fade its solid
      // angle at the end of the joint, without moving it into empty air.
      vec2 fade = 1. - smoothstep(0.55 * wallReach, wallReach, vec2(du, dv));
      adjacentPlanes = sizeM * (u * nearerPlane(u0, u1) + v * nearerPlane(v0, v1));
      adjacentWeight = u * fade.x + v * fade.y;
    #endif
    return u * du + v * dv + abs(face) * 100.;
  }

  // Keep thin strokes close to their original colour. At a dense joint
  // leave some reflected light in every channel, even under a second
  // layer of screen-space occlusion. Zero pigment still passes all light.
  vec3 wallTransmission(vec3 pigment) {
    return 1. / (1. + pigment);
  }

  // Use two sizes of the plaster brush. Fade the displacement at
  // both ends of the wash to keep the seam solid and the open wall clean.
  float wallStrokeBand(float d, vec2 st, vec2 dx, vec2 dy, float amount) {
    if (d >= 1.) return 0.;
    float wash = (1. - d) * (1. - d);
    if (amount <= 0.) return wash;
    vec2 broad = vec2(0.86, 0.55), small = vec2(2.05, 1.42);
    vec2 body = textureGrad(plaster, st * broad, dx * broad, dy * broad).rg - 0.5;
    vec2 tips = textureGrad(plaster, st * small + 0.035 * body.yx, dx * small, dy * small).rg - 0.5;
    float mark = dot(body, vec2(2.45, 1.02)) + dot(tips, vec2(1.25, -0.58));
    float wet = clamp(wash + amount * mark * wash * (1. - wash), 0., 1.);
    float blocks = 0.19 * smoothstep(0.044, 0.115, wet) + 0.31 * smoothstep(0.21, 0.295, wet)
                 + 0.32 * smoothstep(0.46, 0.585, wet) + 0.18 * smoothstep(0.70, 0.88, wet);
    return mix(wet, blocks, min(0.62, 0.6 * amount));
  }

  vec3 wallOcclusion(vec3 normal, float eye) {
    vec3 face = sign(normal) * step(0.99, abs(normal));
    vec3 p = vConcrete.xyz;
    bool level = abs(face.y) > 0.5;
    vec2 uv = level ? p.xz : vec2(p.x - p.z, p.y);
    float reach = max(0.05, wallReach);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    if (eye >= 65. || dot(face, face) == 0.) return vec3(1.);
    bool washEnabled = wallMode != 0 && wallStrength > 0.;
    // Soar2 still needs the reflecting planes on vertical walls when
    // the artist turns the dark wash off. Other surfaces can skip them.
    #if defined(CONCRETE_RELIEF) && defined(USE_SHADOWMAP) && defined(SHADOWMAP_TYPE_PCF) && NUM_DIR_LIGHT_SHADOWS > 1
      if (!washEnabled && level) return vec3(1.);
    #else
      if (!washEnabled) return vec3(1.);
    #endif
    vec3 dist = wallDistances(face);
    if (!washEnabled) return vec3(1.);
    float horizontal = min(dist.x, dist.z);
    float nearest = min(dist.y, horizontal);
    if (nearest >= reach) return vec3(1.);
    float fade = 1. - smoothstep(18., 65., eye);
    float d = nearest / reach;
    float strength = wallStrength * fade;
    if (wallMode == 1) {
      float wide = 1. - smoothstep(0., 1., sqrt(d));
      return wallTransmission(vec3(strength * (0.67 * wide + 0.22 * exp(-d / 0.052))));
    }

    // On walls pull paint vertically, even where it collects below a
    // sill. On floors follow each joint in the storey's own axes.
    vec2 gaps = vec2(dist.y, horizontal);
    if (level) gaps = abs(vWallX.y) > 0.5 ? dist.xz : dist.zx;
    float scale = 1. / max(0.22, wallBrushSize);
    float amount = wallBrush * brushwork;
    vec2 st = uv * scale;
    dx *= scale;
    dy *= scale;
    float a = level ? wallStrokeBand(gaps.x / reach, st.yx, dx.yx, dy.yx, amount)
                    : wallStrokeBand(gaps.x / reach, st, dx, dy, amount);
    float b = wallStrokeBand(gaps.y / reach, st, dx, dy, amount);
    // Cover the remaining unpainted area at a corner.
    float pigment = a + (1. - a) * b;
    float tight = exp(-d / 0.095);
    float occ = 0.70 * pigment + 0.215 * tight;
    vec3 dye = mix(wallDye, vec3(1.), 0.45 * tight);
    return wallTransmission(dye * (strength * occ));
  }
`;
