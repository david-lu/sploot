import * as THREE from 'three';

// GBA hold the nearest perpendicular surfaces. Offsets from the cell centre
// retain sub-cell precision at the base of a wall. Zero means open space.
export const CELL_STEPS = 16;

export const WALL_AO = {
  wallAO: 'Painted', wallStrength: 0.72, wallReach: 0.67, wallBrush: 1.18, wallBrushSize: 1.24, wallPigment: 'Indigo',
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
  readonly wallDye = new THREE.Uniform(new THREE.Vector3().fromArray(PIGMENTS.Indigo));
  readonly wallMask = new THREE.Uniform(false);
  readonly wallGray = new THREE.Uniform(false);

  set(settings: typeof WALL_AO) {
    this.wallMode.value = Math.max(0, WALL_MODES.indexOf(settings.wallAO));
    this.wallStrength.value = settings.wallStrength;
    this.wallReach.value = settings.wallReach;
    this.wallBrush.value = settings.wallBrush;
    this.wallBrushSize.value = settings.wallBrushSize;
    const dye = Object.hasOwn(PIGMENTS, settings.wallPigment) ? settings.wallPigment as keyof typeof PIGMENTS : 'Indigo';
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
    vec3 dist = abs(offset) + 100. * (1. - step(vec3(0.5), planes));
    return vec2(dot(dist, u), dot(dist, v));
  }
  float joinDistance(float a, float b, float t, float width) {
    // A missing neighbour indicates the end of the joint, as at a door.
    return mix(min(a * width, wallReach), min(b * width, wallReach), smoothstep(0., 1., t));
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
    float du = joinDistance(min(a.x, b.x), min(c.x, e.x), dot(fraction, v), dot(sizeM, u));
    float dv = joinDistance(min(a.y, c.y), min(b.y, e.y), dot(fraction, u), dot(sizeM, v));
    return u * du + v * dv + abs(face) * 100.;
  }

  // Keep thin strokes close to their original colour. At a dense joint
  // leave some reflected light in every channel, even under a second
  // layer of screen-space occlusion. Zero pigment still passes all light.
  vec3 wallTransmission(vec3 pigment) {
    return 1. / (1. + pigment);
  }

  // At the centre of a recess both falloffs are one. The brush only
  // changes their transition, so no plane search or paint samples apply.
  vec3 insideJoint(float eye) {
    if (wallMode == 0 || wallStrength <= 0. || eye >= 65.) return vec3(1.);
    float strength = wallStrength * (1. - smoothstep(18., 65., eye));
    if (wallMode == 1) return wallTransmission(vec3(strength * (0.67 + 0.22)));
    return wallTransmission(mix(wallDye, vec3(1.), 0.45) * (strength * (0.70 + 0.215)));
  }

  vec3 wallOcclusion(vec3 normal, float eye) {
    vec3 face = sign(normal) * step(0.99, abs(normal));
    vec3 p = vConcrete.xyz;
    vec2 uv = abs(face.y) > 0.5 ? p.xz : vec2(p.x - p.z, p.y);
    float reach = max(0.05, wallReach);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    if (wallMode == 0 || wallStrength <= 0. || eye >= 65.) return vec3(1.);
    if (dot(face, face) == 0.) return vec3(1.);
    vec3 dist = wallDistances(face);
    float horizontal = min(dist.x, dist.z);
    float nearest = min(dist.y, horizontal);
    if (nearest >= reach) return vec3(1.);
    float fade = 1. - smoothstep(18., 65., eye);
    float d = nearest / reach;
    float wide = 1. - smoothstep(0., 1., sqrt(d));
    float tight = exp(-d / 0.052);
    float strength = wallStrength * fade;
    if (wallMode == 1) return wallTransmission(vec3(strength * (0.67 * wide + 0.22 * tight)));

    // Brush parallel to the joint. On floors the local axes may have
    // turned a quarter turn with the storey.
    bool alongY = horizontal < dist.y;
    if (abs(face.y) > 0.5) alongY = (dist.x < dist.z) != (abs(vWallX.y) > 0.5);
    float scale = 1. / max(0.22, wallBrushSize);
    vec2 st = (alongY ? uv.yx : uv) * scale;
    dx = (alongY ? dx.yx : dx) * scale;
    dy = (alongY ? dy.yx : dy) * scale;
    float amount = wallBrush * brushwork;
    float pigment = wide;
    if (amount > 0.) {
      vec2 broad = vec2(0.86, 1.3), small = vec2(2.3, 3.9);
      vec2 rough = textureGrad(plaster, st / 0.91, dx / 0.91, dy / 0.91).rb - 0.5;
      vec2 br = textureGrad(skyBrush, st * broad + 0.047 * rough, dx * broad, dy * broad).rg - 0.5;
      vec2 fine = textureGrad(skyBrush, st * small + 0.072 * br, dx * small, dy * small).rg - 0.5;
      float edge = 1.36 * br.r + 0.7 * fine.r + 0.52 * rough.y + 0.2 * br.g;
      // Only the transition breaks. Preserve both clear plaster and the
      // deepest contact, with a small pool of pigment along the drying rim.
      float wet = clamp(wide + amount * edge * min(wide * 2.2, 0.62 * (1. - wide)), 0., 1.);
      float steps = 0.25 * smoothstep(0.047, 0.105, wet) + 0.24 * smoothstep(0.22, 0.29, wet)
                  + 0.23 * smoothstep(0.405, 0.50, wet) + 0.28 * smoothstep(0.64, 0.90, wet);
      float pool = 1. - smoothstep(0., 0.056, abs(wet - 0.17));
      pigment = mix(wet, steps, min(0.88, amount * 0.78)) + 0.075 * pool * amount;
    }
    float occ = 0.70 * pigment + 0.215 * tight;
    vec3 dye = mix(wallDye, vec3(1.), 0.45 * tight);
    return wallTransmission(dye * (strength * occ));
  }
`;
