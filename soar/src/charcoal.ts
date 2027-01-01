import * as THREE from 'three';
import { CHARCOAL_STENCIL, FISH_STENCIL } from './actorShadows';
import { fishBend, fishMotion, hideWash, whalePaint } from './animalPaint';
import { brushTexture } from './brushstroke';
import { bindDissolve } from './dissolve';
import { bindOutpostFinish, type OutpostFinish } from './outpostFinish';
import type { MossPaint } from './plaster';
import { bindFishLight } from './fishLight';
import { castShadows, surfacePaint } from './shadowColour';
import charcoalUrl from '../../src/brushes/charcoal.png?url';

// Bring the darker imported armour and equipment into the range of
// Fey's paint before lighting. Keep the same swatch across detail levels.
export const ROOFTOP_PAINT = new THREE.Color().setScalar(1.8);
// The soldier is dark armour by design, and its baked colours are already where they should be.
export const SOLDIER_PAINT = new THREE.Color().setScalar(1);

// Every material uses the same paper, even the stand-ins drawn before
// the models load. Mid-grey gives a clean wash until the scan arrives.
export const charcoalSurfaces = new WeakMap<THREE.Material, string | Extract<PropFinish, { kind: 'outpost' }>>();
export const paper = new THREE.Uniform<THREE.Texture>(new THREE.DataTexture(new Uint8Array([128]), 1, 1, THREE.RedFormat));
paper.value.needsUpdate = true;
export async function loadCharcoal() {
  const grain = await new THREE.TextureLoader().loadAsync(charcoalUrl);
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.anisotropy = 4;
  paper.value.dispose();
  paper.value = grain;
}

// Keep the marks on the drawing as she moves. Sample the skinned meshes
// before deformation, and the simulated shawl in its woven coordinates.
const coordinates = /* glsl */ `
  #ifdef CHARCOAL_HAIR
    const float hair = 1.0;
  #else
    const float hair = 0.0;
  #endif
  varying vec3 vPaper;
  varying vec3 vProjection;
`;
const vertex = /* glsl */ `
  #ifdef CHARCOAL_METAL
    // The other models are authored in metres. Match the
    // density of Fey's marks in her larger bind pose, even after a drop.
    vPaper = position * 2.4;
    vProjection = abs(normal);
  #elif defined(CHARCOAL_HAIR)
    // Each lock has root-to-tip UVs. Its bind position distinguishes
    // locks that share a strip of the atlas, even as the hair bends.
    vPaper = vec3(uv * vec2(0.93, 1.24), 0.0);
    vProjection = position;
  #elif defined(USE_SKINNING)
    vPaper = position;
    vProjection = abs(normal);
  #else
    vPaper = vec3(uv * vec2(4.0, 2.8), 0.0);
    vProjection = vec3(0.0, 0.0, 1.0);
  #endif
`;

const marks = /* glsl */ `
  uniform sampler2D tCharcoal;
  // Three defines USE_SKINNING only in the vertex shader. The portrait
  // and the other atlas regions share a program and differ by skin weight.
  #if defined(CHARCOAL_METAL) || defined(CHARCOAL_HAIR)
    const float skin = 0.0;
  #else
    #define CHARCOAL_PORTRAIT
    uniform float skin;
  #endif

  // Blend along all three planes on the models authored in metres.
  // Fey keeps her original two-dimensional paper coordinates.
  float charcoal(vec3 p, vec3 w) {
    #ifdef CHARCOAL_METAL
      return dot(w, vec3(texture2D(tCharcoal, p.zy).r, texture2D(tCharcoal, p.xz).r, texture2D(tCharcoal, p.xy).r));
    #else
      return texture2D(tCharcoal, p.xy).r;
    #endif
  }
`;

// Reuse the same projection for pigment and all three grain samples.
const projection = /* glsl */ `
  #ifdef CHARCOAL_METAL
    vec3 paperWeights = pow(vProjection, vec3(4.0));
    paperWeights /= max(0.001, paperWeights.x + paperWeights.y + paperWeights.z);
  #else
    const vec3 paperWeights = vec3(0.0, 0.0, 1.0);
  #endif
`;

const brush = /* glsl */ `
  uniform sampler2D tActorBrush;
  #ifdef CHARCOAL_WALRUS
    // Blend fine bristle tracks into each stroke at riding distance.
    vec2 strokeAt(vec2 uv) { return texture2D(tActorBrush, uv, 0.85).rg - 0.5; }
  #else
    vec2 strokeAt(vec2 uv) { return texture2D(tActorBrush, uv).rg - 0.5; }
  #endif
`;

// Mute the olive paint before lighting, keeping the orange visor and cool joints.
const armor = /* glsl */ `
  #if defined(CHARCOAL_METAL) && !defined(CHARCOAL_PROP)
    vec3 paint = diffuseColor.rgb;
    float olive = smoothstep(0.0, 0.12, (paint.g - max(paint.r, paint.b)) / max(0.001, paint.g));
    float grey = dot(paint, vec3(0.2126, 0.7152, 0.0722));
    diffuseColor.rgb = mix(paint, vec3(grey), 0.62 * olive);
  #endif
`;

// Lay a light tint along the pencil strokes, keeping the atlas lines sharp.
const silver = /* glsl */ `
  #ifdef CHARCOAL_HAIR
    vec2 flow = vPaper.yx + vec2(0.34, 0.11) * vProjection.xz;
    vec2 sweep = strokeAt(flow * vec2(0.74, 1.42));
    float crest = vProjection.y + 0.17 * vProjection.x + 0.10 * sweep.g;
    float chalk = (1.0 - smoothstep(0.03, 0.10, abs(crest - 4.07)))
                * smoothstep(-0.04, 0.14, sweep.r);
    vec3 paint = sweep.r * vec3(0.50, 0.46, 0.40) + sweep.g * vec3(0.26, 0.07, -0.16)
               + chalk * vec3(0.27, 0.24, 0.19);
    diffuseColor.rgb *= 1.0 + brushwork * paint;
  #endif
`;

// Both paint textures have horizontal marks. Use the turn towards the
// sun and sky for the short axis so they curve around the form. Sample
// before occlusion so a moving cast shadow can't slide the paint.
const shadowBrush = /* glsl */ `
  vec2 shadowStroke(sampler2D marks, vec3 p, vec3 n, vec3 sun) {
    float level = 0.24 * dot(n, sun) + 0.16 * n.y + 0.125 * p.y + 0.047 * p.z;
    // Stagger the ends of the two passes in the rest pose.
    vec2 along = vec2(p.z + 0.63 * p.x, p.x - 0.51 * p.z);
    vec2 wash = texture2D(marks, vec2(0.61 * along.x, level), 0.14).rg - 0.502;
    vec2 tip = texture2D(marks, vec2(0.87 * along.y, 2.5 * level)
                         + 0.115 * wash.yx + 0.31, -0.24).rg - 0.502;
    // Ease out the short marks first at steep turns and at a distance.
    float footprint = max(fwidth(level), 0.20 * length(fwidth(p)));
    float fine = 1.0 - smoothstep(0.009, 0.046, footprint);
    return (wash + 0.87 * fine * tip) * (1.0 - smoothstep(0.035, 0.125, footprint));
  }
`;

// Retain Soar's directional light, sky irradiance and shadow maps. Break
// the boundaries of the light and half-tone with the same dry grain.
const shade = /* glsl */ `
  #ifdef SOAR_PANEL
    float stroke = panelPressure.x;
    float grain = panelPressure.y;
  #else
    float tooth = charcoal(vPaper * 1.24, paperWeights) - 0.5;
    float smudge = charcoal(vPaper * 0.34 + 0.14, paperWeights) - 0.5;
    vec3 drag = vPaper;
    drag.x += drag.y * (0.52 * (1.0 - hair));
    drag.z -= drag.y * (0.46 * (1.0 - hair));
    float stroke = charcoal(drag * vec3(0.92, 0.062, 0.88) + 0.32, paperWeights) - 0.5;
    #ifdef CHARCOAL_HAIR
      float grain = 0.21 * tooth + 0.15 * smudge + 0.89 * stroke;
    #else
      float grain = tooth * 0.61 + smudge * 0.31 + stroke * 0.52;
    #endif
  #endif
  // Read the incident angle and the fraction of sunlight which survived
  // the shadow maps. A cast shadow should break up just like a form shadow.
  float light = 0.6;
  #if NUM_DIR_LIGHTS > 0
    light = dot(normal, directionalLights[0].direction);
    vec3 beam = directionalLights[0].color * diffuseColor.rgb * RECIPROCAL_PI;
    float sun = dot(beam, vec3(1.0));
    float received = dot(reflectedLight.directDiffuse, vec3(1.0));
    #ifdef SOAR_SKY_ACCESS
      // With the key off a sun-facing normal alone cannot light a plate.
      light = min(light, received / max(0.0001, sun));
    #else
      if (sun > 0.0001) light = min(light, received / sun);
    #endif
  #endif
  float viewDot = dot(normal, geometryViewDir);
  float facing = abs(viewDot);
  #ifdef CHARCOAL_PORTRAIT
  float face = smoothstep(0.83, 1.0, skin);
  // The portrait has flattened lighting normals. Seen from the side the
  // whole nose reads as an edge, so reserve contour ink for the outer jaw
  // and temples. The texture already carries the lines inside the face.
  float features = face * smoothstep(0.105, 0.228, vPaper.z) * smoothstep(3.5, 3.63, vPaper.y);
  float plane = max(face * smoothstep(0.15, 0.76, facing), 0.9 * features);
  // Leave a quiet wash across the bridge and inner eyes even in side
  // light. Fade it out above the drawn tip and towards the cheekbones.
  float wash = face * (1.0 - smoothstep(0.04, 0.19, abs(vPaper.x)))
    * smoothstep(3.71, 3.77, vPaper.y) * (1.0 - smoothstep(3.89, 4.05, vPaper.y));
  #else
    const float features = 0.0, plane = 0.0, wash = 0.0;
  #endif

  // Fey's feathered half-tone on cloth, armour and painted props.
  float distanceToLight = light - 0.285 + 0.24 * plane;
  float transition = 1.0 - smoothstep(0.03, 0.29, abs(distanceToLight));
  float shadowGrain = 0.45 * grain;
  #if defined(CHARCOAL_WALRUS) && defined(SOAR_MASKED_CONTOUR)
    float load = hide * min(1.0, 1.5 * brushwork);
    vec2 pull = shadowStroke(tActorBrush, vPaper, normal * mat3(viewMatrix), wetSun);
    shadowGrain = mix(shadowGrain, 0.58 * pull.r, 0.47 * load);
  #endif
  float feather = clamp(0.5 * fwidth(distanceToLight), 0.065, 0.13);
  float rubbed = distanceToLight + (0.56 - 0.23 * skin + 0.17 * stroke) * shadowGrain;
  float lit = smoothstep(-feather, feather, rubbed);
  float deep = 1.0 - smoothstep(-0.29, -0.02, light + 0.22 * shadowGrain);
  // Lift the two shadow tones without washing out the graphite contours.
  vec3 shadow = vec3(0.68, 0.59, 0.57) - deep * vec3(0.19, 0.17, 0.12);
  #if defined(CHARCOAL_WALRUS) && defined(SOAR_MASKED_CONTOUR)
    // Carry a little warmth from the turning plane into the cool half-tone.
    shadow *= 1.0 + load * (0.24 * pull.r + vec3(0.23, 0.03, -0.19) * pull.g);
  #endif
  vec3 tone = mix(shadow, vec3(1.12, 1.05, 0.96), lit);
  tone = mix(tone, vec3(1.03, 1.0, 0.96), 0.19 * skin + 0.52 * plane + 0.26 * wash);
  float pressure = (0.14 + 0.16 * (1.0 - lit) + 0.79 * transition) * (1.0 - 0.46 * skin - 0.26 * plane - 0.23 * wash);

  #ifdef SOAR_MASKED_CONTOUR
    // Soar2 picks up the surrounding paint after the scene is resolved.
    const float edge = 0.0;
  #else
    // Fade the charcoal contour as the change across a pixel exceeds
    // its half-width. Measure before abs to avoid flashes on thin edges.
    const float halfWidth = 0.16;
    float coverage = halfWidth / (halfWidth + fwidth(viewDot));
    float rim = 1.0 - smoothstep(0.0, 2.0 * halfWidth, facing);
    float edge = (0.65 - 0.25 * hair) * (1.0 - features) * rim * coverage;
  #endif

  // Silver pigment shares the cloth's light and half-tone. Cool its
  // shadow without putting any of the blocked sunlight back into it.
  tone *= mix(vec3(1.0), vec3(0.94, 1.08, 1.24), hair * (1.0 - lit));
  // Use the full colour of the probe on skin, hair, cloth and metal.
  // Catch the sky just inside the outline on upward-facing curves.
  float up = dot(normal, viewMatrix[1].xyz);
  float below = 0.5 - 0.5 * up;
  #if defined(SOAR_SKY_ACCESS) && defined(CHARCOAL_WALRUS)
    // The forward probe already lights the pale belly from the cloud deck.
    // Fade the extra wash and overhead fill as the hide turns down.
    float skyWeight = smoothstep(-0.85, 0.2, up);
  #else
    const float skyWeight = 1.0;
  #endif
  float bounce = (0.30 + 0.16 * deep) * (0.55 + below) * skyWeight;
  float reflected = 0.22 + 0.24 * plane + bounce * (1.0 - lit) * (1.0 - plane);
  float skyEdge = (1.0 - smoothstep(0.02, 0.55, facing)) * smoothstep(-0.32, 0.63, up);
  outgoingLight += reflectedLight.indirectDiffuse * (reflected
    + vec3(0.58, 0.73, 1.0) * skyEdge * (1.0 - plane));
  #ifdef USE_LIGHT_PROBES
    tone *= 0.78;
  #endif
  outgoingLight *= tone;

  #if defined(USE_LIGHT_PROBES) && NUM_DIR_LIGHTS > 0
    // A plane facing away from the probe's side light can receive almost
    // nothing. Use the geometric mean of sky and daylight luminance for
    // bounce, scaling all channels together to preserve the sky's hue.
    vec3 sky = max(shGetIrradianceAt(vec3(0.0, 1.0, 0.0), lightProbe), 0.0);
    #ifdef SOAR_SKY_ACCESS
      sky *= skyAccess;
    #endif
    vec3 fill = sky * sqrt(1.0 + luminance(directionalLights[0].color) / max(luminance(sky), 1e-6));
    #ifdef SOAR_PANEL
      // A blocked or back-facing panel sees skylight. The key must
      // not re-enter the shadow through the painted reflection.
      float enamelKey = smoothstep(0.0, 0.48, light);
      fill = mix(sky, fill, enamelKey);
    #elif defined(SOAR_SKY_ACCESS) && defined(CHARCOAL_METAL) && !defined(CHARCOAL_FISH)
      // Preserve the cool value of the armour in the absence of a key.
      vec3 skyFloor = sky * (1. + 0.52 * smoothstep(0., 0.29, wetSun.y));
      fill = mix(skyFloor, max(skyFloor, fill), smoothstep(0., 0.48, light));
    #endif
    // Lift only the missing light, keeping the two shadow tones distinct.
    vec3 shadedPaint = diffuseColor.rgb * shadow * fill * (1.5 * RECIPROCAL_PI);
    outgoingLight += 0.46 * skyWeight * max(shadedPaint - outgoingLight, 0.0);
    float roughness = 0.5;
    #ifdef SOAR_PANEL
      roughness = mappedRoughness(panelRoughness, panelPolish);
    #endif
    #if defined(SOAR_PANEL) && defined(OUTPOST_EDGES)
      // Block the reflected sky into two broad strokes over a curved
      // shoulder. On upright plates draw it down from the top instead.
      // Only the light boundary follows the bristles. The lower brush
      // stays in shade when the sun goes behind a cloud or a wall.
      float coat = min(1., 1.65 * brushwork) * panelBrush * panelReach;
      #ifdef OUTPOST_MOSS
        // The moss interrupts the enamel reflection. Carry the
        // contact shadow through the growth at the foot of the plate.
        float rooted = (1. - bareMetal) * coat;
        if (rooted > 0.) {
          float rise = max(0., vPropPoint.w);
          float drag = clamp(0.51 * panelDrag + 0.31 * stroke, -0.18, 0.18);
          float low = rise + 0.16 * drag;
          float base = 1. - smoothstep(0.018, 0.17, low);
          float tip = smoothstep(0.08, 0.36, rise + 0.38 * drag);
          float upright = 1. - smoothstep(0.55, 0.95, up);
          float pool = 0.22 * (1. - tip) + 0.33 * base;
          vec3 hue = mix(vec3(0.76, 0.90, 1.23), vec3(1.05, 1.03, 0.97), tip);
          outgoingLight *= mix(vec3(1.), hue * (1. - pool), rooted * upright);
          outgoingLight += rooted * upright * tip * reflectedLight.directDiffuse * 0.09;
        }
        coat *= bareMetal;
      #endif
      if (coat > 0.) {
        float turn = up + 0.54 * panelDrag;
        float shoulder = 0.54 * smoothstep(0.33, 0.47, turn) + 0.46 * smoothstep(-0.38, 0.88, up);
        float crown = smoothstep(0.74, 0.90, turn);
        float height = panelLevel + 0.19 * panelDrag;
        float upright = 0.44 * smoothstep(0.545, 0.66, height) + 0.43 * smoothstep(0.11, 0.96, height);
        float exposure = mix(shoulder, upright, panelUpright);
        float underside = 1. - smoothstep(-0.51, -0.13, turn);
        float glaze = 0.61 + 0.53 * exposure - 0.19 * underside + 0.085 * crown;
        float ledge = panelUpright * (1. - smoothstep(0.036, 0.23, vEdges.w + 0.06 * panelDrag));
        float cut = panelUpright * (1. - smoothstep(0.018, 0.065, abs(height - 0.60)));
        float foot = panelUpright * (1. - smoothstep(0.048, 0.17, height));
        float shine = smoothstep(0.21, 0.40, light + 0.45 * panelDrag);
        // The hard cut and bristle flashes belong to the key. Let a
        // wider, cooler plane turn towards the sky on the shaded side.
        float skyTurn = mix(smoothstep(-0.34, 0.92, up + 0.12 * panelDrag),
                            smoothstep(0.06, 1., height), panelUpright);
        glaze = mix(0.73 + 0.39 * skyTurn - 0.12 * underside, glaze, enamelKey);
        vec3 pigment = RECIPROCAL_PI * sqrt(max(diffuseColor.rgb, 0.));
        vec3 enamel = outgoingLight * (glaze * vec3(0.80, 0.85, 1.03))
                    + reflectedLight.directDiffuse * vec3(0.51, 0.33, 0.18) * (0.39 + 0.61 * shine) * (1. - 0.48 * foot)
                    + fill * pigment * (0.048 * skyTurn + enamelKey * (0.024 * exposure + 0.081 * cut + 0.068 * crown));
        // Cool reflected sky against a warm half-tone. Catch one
        // broken light on the bevel and carry it around the pipe.
        float keyFace = smoothstep(0.02, 0.55, light);
        float upper = smoothstep(0.27, 0.9, exposure);
        float face = smoothstep(-0.65, 0.54, dot(normal, directionalLights[0].direction));
        vec3 cool = vec3(0.79, 0.89, 1.08);
        enamel *= mix(cool, vec3(1.10, 1.04, 0.91), 0.58 * face + 0.42 * keyFace);
        float curve = 1. - smoothstep(0.04, 0.19, abs(turn - 0.68));
        float touch = smoothstep(-0.03, 0.11, grain + 0.61 * stroke + 0.42 * panelDrag);
        float accent = mix(curve * shoulder, 0.48 * cut, panelUpright) * touch;
        float skim = smoothstep(0.74, 0.97, height) * (1. - ledge);
        float reflection = mix(0.46 * skyTurn, mix(upper, skim + 0.24 * upper, panelUpright), enamelKey);
        accent *= enamelKey;
        enamel += pigment * fill * (reflection * vec3(0.043, 0.071, 0.098)
          + 0.23 * accent * vec3(1., 0.93, 0.74));
        enamel += reflectedLight.directDiffuse * (1.04 * accent);
        enamel *= 1. - 0.40 * ledge - 0.19 * foot - 0.12 * (1. - upper) * (1. - face);
        #ifdef OUTPOST_MOSS
          // The warm deck sends light back up a plate, less onto a bend.
          // Drag that edge with the existing panel brush and leave a cool
          // seam where the fitting blocks the last strip of open sky.
          if (vBed.w >= 0. && vPropPoint.w < 1.65 && up < 0.92) {
            float rise = max(0., vPropPoint.w);
            float pull = clamp(0.54 * panelDrag + 0.25 * stroke, -0.22, 0.22);
            float low = rise + 0.12 * pull;
            float seam = 1. - smoothstep(0.018, 0.15, low);
            float shade = 1. - smoothstep(0.09, 0.53, rise);
            float side = 1. - smoothstep(0.3, 0.92, up);
            float slope = clamp(0.08 * (vPaper.z + 0.4 * vPaper.x), -0.32, 0.32);
            float blade = 1. - smoothstep(0.31, 0.54, rise + slope - 1.6 * pull);
            float spread = 1. - smoothstep(0.18, 1.42, rise - pull);
            float lift = mix(spread, blade, 0.36) * smoothstep(0.03, 0.23, low);
            // A back-facing plate skips the shadow map. Take the return
            // from the lower hemisphere of the probe, including in shade.
            vec3 deck = max(shGetIrradianceAt(vec3(0., -1., 0.), lightProbe), 0.);
            #ifdef SOAR_SKY_ACCESS
              deck *= skyAccess;
            #endif
            float keyFacing = max(0., dot(normal, directionalLights[0].direction));
            float load = mix(0.081, 0.245, panelUpright) * side * (1. - 0.8 * up)
                       * lift * (1. - 0.55 * keyFacing);
            vec3 returned = 0.38 * sky + 0.64 * deck;
            #ifdef SOAR_DECK_BOUNCE
              // Approximate the diffuse reflectance of the warm slab.
              // A covered patch returns only the sky and the low probe.
              float patchLight = deckBounce(castPoint, normal * mat3(viewMatrix), rise, length(vViewPosition));
              returned += directionalLights[0].color * (0.23 * patchLight);
            #endif
            enamel += pigment * returned * vec3(1.15, 0.89, 0.72) * load;
            enamel *= 1. - side * (0.18 * shade + 0.39 * seam) * vec3(1., 0.95, 0.79);
          }
        #endif
        // Rough oxide scatters the light rather than reflecting the
        // distinct bands of sky and ground in the intact coating.
        outgoingLight = mix(outgoingLight, enamel, coat * (1. - 0.85 * panelMetal.x));
      }
      float sheen = panelMetal.y * surfaceSpecularity;
      #ifdef OUTPOST_MOSS
        sheen *= bareMetal;
      #endif
      if (sheen > 0.) {
        // A broad, view-dependent glint on brushed steel. Only the
        // surviving beam can light it. The sky can still reflect in shade.
        vec3 ray = reflect(-geometryViewDir, normal);
        vec3 env = max(shGetIrradianceAt(ray * mat3(viewMatrix), lightProbe), 0.);
        #ifdef SOAR_SKY_ACCESS
          env *= skyAccess;
        #endif
        float rim = pow(1. - clamp(facing, 0., 1.), 3.);
        float alignment = clamp(dot(ray, directionalLights[0].direction), 0., 1.);
        // Keep the original width and peak at the dry panel finish.
        float focus = 0.48 * 0.48 / (roughness * roughness);
        float glint = focus * pow(alignment, 14. * focus) * max(light, 0.) * max(0., 1. + 2.2 * grain);
        outgoingLight += sheen * RECIPROCAL_PI * (env * (0.033 + 0.115 * rim)
          + directionalLights[0].color * (0.32 * glint));
      }
    #elif defined(SOAR_SKY_ACCESS) && defined(CHARCOAL_METAL)
      // The metal batches also carry the animals. Use the broad marks
      // in the rest pose, keeping the fine graphite off the reflection.
      #ifndef SOAR_PANEL
        #if defined(CHARCOAL_WALRUS)
          float finish = mix(0.42, 0.71, hide);
        #elif defined(CHARCOAL_WHALE)
          float finish = 0.66;
        #elif defined(CHARCOAL_FISH)
          float finish = 0.41;
        #elif defined(CHARCOAL_PROP)
          float finish = 0.58;
        #else
          float finish = 0.49;
        #endif
        roughness = mappedRoughness(finish, brushwork * (0.23 * smudge + 0.14 * stroke));
      #endif
      // Reflect only the sunlight that reached the surface. A mossy
      // foot loses the metal highlight as well as the rain film below.
      float shine = paintedHighlight(normal, geometryViewDir, directionalLights[0].direction, roughness);
      #ifdef OUTPOST_MOSS
        shine *= bareMetal;
      #endif
      outgoingLight += reflectedLight.directDiffuse * (0.13 * surfaceSpecularity * shine);
    #endif
    #ifdef SOAR_FIBRES
      // Silvery hair and rough cloth catch grazing light. Modulate the
      // width with the existing strands, leaving the drawn face alone.
      vec3 l = directionalLights[0].direction;
      vec2 fibre = fibreResponse(normal, geometryViewDir, l, roughness);
      float grazing = pow(1. - clamp(facing, 0., 1.), 2.5);
      float fibres = (1. - 0.91 * skin) * (0.65 + 0.60 * hair) * (1. + 0.35 * stroke);
      vec3 incident = directionalLights[0].color * (1. - soarCast);
      vec3 pigment = mix(vec3(1.), sqrt(max(diffuseColor.rgb, 0.)), 0.55);
      vec3 reflection = reflect(-geometryViewDir, normal) * mat3(viewMatrix);
      vec3 environment = max(shGetIrradianceAt(reflection, lightProbe), 0.) * skyAccess;
      vec3 sheen = (fibre.x * incident + 0.10 * grazing * environment) * surfaceSpecularity;
      vec3 transmitted = (0.15 + 0.20 * hair) * grazing * fibre.y * incident;
      outgoingLight += fibres * pigment * (sheen + transmitted);
    #endif
    if (surfaceWetness > 0.0 && surfaceSpecularity > 0.0) {
      // Keep the portrait soft and let the hair and cloth catch the sky.
      float gloss = (0.64 + 0.26 * hair - 0.44 * skin) * (1.0 + 0.38 * stroke);
      #ifdef OUTPOST_MOSS
        gloss *= bareMetal;
      #endif
      #if defined(SOAR_PANEL) && defined(OUTPOST_EDGES)
        gloss *= 1. - 0.68 * panelMetal.x;
      #endif
      float visibility = clamp(light / max(0.001, dot(normal, directionalLights[0].direction)), 0.0, 1.0);
      float dab = reflectionDabs(vPaper, max(length(dFdx(vPaper)), length(dFdy(vPaper))));
      outgoingLight += wetReflection(normal * mat3(viewMatrix), geometryViewDir * mat3(viewMatrix),
        sky, directionalLights[0].color * visibility, gloss, dab * (1.0 - 0.75 * skin), roughness);
    }
  #endif
  // Draw the grain and contour over the reflected light too.
  float graphite = 1.0 + pressure * mix(grain, shadowGrain, max(transition, 1.0 - lit)) * (1.0 - 0.45 * hair);
  outgoingLight *= max(0.035, graphite * (1.0 - edge));
`;

/** Keep the glTF colour atlas under the charcoal washes. */
export function charcoalMesh(mesh: THREE.SkinnedMesh, surface?: string) {
  const draw = (m: THREE.Material) => {
    const s = m as THREE.MeshStandardMaterial;
    if (s.map) s.map.anisotropy = 8;
    const flat = new THREE.MeshLambertMaterial({ map: s.map, color: s.color, alphaTest: s.alphaTest, side: s.side });
    if (surface === 'metal') flat.color.multiply(ROOFTOP_PAINT);
    return charcoalMaterial(flat, surface ?? s.name, surface === undefined);
  };
  mesh.material = Array.isArray(mesh.material) ? mesh.material.map(draw) : draw(mesh.material);
}

type PropFinish =
  | { kind: 'walrus' | 'whale' }
  | { kind: 'fish'; time: THREE.Uniform<number>; lighting: Record<string, THREE.Uniform> }
  | { kind: 'outpost'; paint: OutpostFinish; edges: boolean; moss?: MossPaint };

// Three already keys programs by defines, geometry, lights and target. Keep
// the key independent of callback source, texture identity and paint values.
const charcoalKey = () => 'soar-charcoal';

export function charcoalMaterial(material: THREE.MeshLambertMaterial, surface: string | PropFinish = '', player = false) {
  const detail = typeof surface === 'string' ? undefined : surface;
  const name = typeof surface === 'string' ? surface : 'prop';
  charcoalSurfaces.set(material, detail?.kind === 'outpost' ? detail : name);
  const metal = name === 'metal' || name === 'prop';
  material.defines = { ...material.defines };
  if (metal) material.defines.CHARCOAL_METAL = '';
  if (player) material.defines.CHARCOAL_PLAYER = '';
  if (metal || player) {
    // Receive moving shadows in the material, before the MSAA resolve.
    material.stencilWrite = true;
    material.stencilRef = detail?.kind === 'fish' ? FISH_STENCIL : CHARCOAL_STENCIL;
    material.stencilZPass = THREE.ReplaceStencilOp;
  }
  if (name === 'prop') material.defines.CHARCOAL_PROP = '';
  if (name === 'hair') material.defines.CHARCOAL_HAIR = '';
  if (detail) material.defines['CHARCOAL_' + detail.kind.toUpperCase()] = '';
  if (detail?.kind === 'outpost') {
    if (detail.edges) material.defines.OUTPOST_EDGES = '';
    if (detail.moss) material.defines.OUTPOST_MOSS = '';
    if (detail.paint !== 'panel') material.defines.OUTPOST_IMPORTED = '';
  }
  material.customProgramCacheKey = charcoalKey;
  material.onBeforeCompile = (shader) => {
    if (metal || player) castShadows(shader);
    else surfacePaint(shader);
    if (!metal) {
      // Fey never casts into the city maps. Offsetting a sample along
      // each lock's normal by the wall bias splits a single shadow edge.
      shader.vertexShader = shader.vertexShader.replace('#include <shadowmap_vertex>',
        '#undef HAS_NORMAL\n#include <shadowmap_vertex>');
    }
    if (name === 'hair' || name === 'prop') {
      // A strand or shutter edge can cover just one MSAA sample. On
      // fins and eyelids, sampling at the pixel centre can extrapolate
      // vertex colours far beyond the painted range as well.
      for (const part of ['logdepthbuf', 'shadowmap', 'normal', 'color'] as const) {
        if (part === 'color' && detail?.kind !== 'fish' && detail?.kind !== 'walrus') continue;
        const vs = `${part}_pars_vertex` as const, fs = `${part}_pars_fragment` as const;
        shader.vertexShader = shader.vertexShader.replace(`#include <${vs}>`, THREE.ShaderChunk[vs].replaceAll('varying ', 'centroid varying '));
        shader.fragmentShader = shader.fragmentShader.replace(`#include <${fs}>`, THREE.ShaderChunk[fs].replaceAll('varying ', 'centroid varying '));
      }
    }
    const figure = player && material.defines?.SOAR_FIGURE !== undefined;
    if (figure || (detail?.kind === 'walrus' && material.defines?.SOAR_MASKED_CONTOUR !== undefined))
      shader.fragmentShader = shadowBrush + shader.fragmentShader;
    if (!figure && (name === 'hair' || (detail && detail.kind !== 'fish'))) {
      shader.uniforms.tActorBrush = { value: brushTexture('wet') };
      shader.fragmentShader = brush + shader.fragmentShader;
    }
    if (name === 'hair') {
      // Light neighbouring strips as one mass. Blend in the rounded
      // crown in bind space so the normals follow the skinned locks.
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', /* glsl */ `
        vec3 crown = vec3(position.x, max(position.y - 3.92, 0.0), position.z + 0.1);
        vec3 objectNormal = mix(normal, crown * inversesqrt(max(dot(crown, crown), 1e-6)), 0.72);
      `);
    }
    if (detail?.kind === 'fish') {
      shader.uniforms.swimTime = detail.time;
      shader.vertexShader = 'attribute vec4 fishPaint; uniform float swimTime;\n' + shader.vertexShader
        .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb *= fishPaint.rgb;')
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n' + fishBend)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + fishMotion);
    } else if (detail?.kind === 'outpost') {
      bindOutpostFinish(shader, detail.paint, detail.moss);
      bindDissolve(shader);
    }
    if (!metal && name !== 'hair') {
      shader.uniforms.skin = { value: name === 'portrait' ? 1 : /^(skin|feet|face)$/.test(name) ? 0.72 : 0 };
    }
    shader.vertexShader = coordinates + shader.vertexShader.replace('#include <begin_vertex>', vertex + '\n#include <begin_vertex>');
    // A renderer can supply the complete finish for Fey. Keep the same
    // rig, crown normals, paper coordinates and shadow receiver in both.
    if (figure) {
      shader.fragmentShader = coordinates + shader.fragmentShader;
      return;
    }
    shader.uniforms.tCharcoal = paper;
    shader.fragmentShader = coordinates + marks + shader.fragmentShader
      .replace('#include <map_fragment>', projection + (detail?.kind === 'whale' ? whalePaint : '#include <map_fragment>'))
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + (detail?.kind === 'walrus' ? hideWash : armor + silver))
      .replace('#include <opaque_fragment>', shade + '\n#include <opaque_fragment>');
    if (detail?.kind === 'fish') bindFishLight(shader, detail.lighting);
  };
  return material;
}
