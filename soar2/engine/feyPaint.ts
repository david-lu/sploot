import * as THREE from 'three';
import { FIGURE_STENCIL } from '../../soar/src/actorShadows';
import { pigment } from './pigment';

// The colour atlases have ink and painted shadows baked in. Use the
// height of the brush marks for polish, with a dry finish per material.
const dryRoughness: Record<string, number> = {
  portrait: 0.86, face: 0.86, skin: 0.86, feet: 0.86,
  hair: 0.46, shawl: 0.62, cord: 0.81, wraps: 0.78, 'woven ends': 0.78,
  guards: 0.53, toggle: 0.49, 'hammered brass': 0.39, turquoise: 0.35,
};

// Coordinates come from the undeformed figure. The material, normal and
// paint travel together when the character turns or the wings unfurl.
const declarations = /* glsl */ `
  uniform sampler2D tFeyPaint;
  #ifdef CHARCOAL_HAIR
    const float skin = 0.;
  #else
    uniform float skin;
  #endif
  uniform float acrossWeave, feyRoughness;

  vec4 feyMark(vec2 uv) {
    return texture2D(tFeyPaint, uv) - 0.502;
  }
  // Screen derivatives of a coordinate recover its direction on the
  // deformed surface. A collapsed UV must never create a bright speck.
  vec3 feyTangent(vec3 n, vec3 p, float v, float side) {
    vec3 g = cross(dFdy(p), n) * dFdx(v) + cross(n, dFdx(p)) * dFdy(v);
    return g * (side * inversesqrt(max(dot(g,g), 1.e-16)));
  }
`;

const ground = /* glsl */ `
  #if defined(USE_MAP) && defined(CHARCOAL_HAIR)
    // Group the drawing into locks. Leave enough ink to separate them.
    vec4 silver = texture2D(map, vMapUv, 1.42);
    silver.rgb = mix(silver.rgb, vec3(0.50), 0.19 * min(1., 1.5 * brushwork));
    diffuseColor *= silver;
  #elif defined(USE_MAP) && defined(SOAR_PORTRAIT)
    // Soften the finest flecks of pencil before they slip between pixels.
    diffuseColor *= texture2D(map, vMapUv, 0.67);
  #else
    #include <map_fragment>
  #endif
`;

const brush = /* glsl */ `
  #include <normal_fragment_begin>
  float wet = min(1., 1.5 * brushwork);
  vec3 eyeSpace = -vViewPosition;
  vec3 broadNormal = normal;
  vec4 dab;
  float across;
  float detail;
  #if defined(SOAR_PORTRAIT) && defined(USE_MAP)
    // The brows, lids, freckles and mouth are the original drawing.
    // Sweep the wash up the cheeks, then turn it across the forehead.
    vec2 faceUV = vMapUv;
    vec2 cheek = faceUV - vec2(0.5, 0.65);
    vec2 pull = vec2(cheek.x, cheek.y + 0.77 * cheek.x * cheek.x);
    vec4 block = feyMark(pull * vec2(0.62, 0.65) + vec2(0.39, 0.26));
    dab = block + 0.27 * feyMark(pull * vec2(1.45, 1.72) + 0.046 * block.ba);
    across = pull.y;
    float pixel = max(length(dFdx(faceUV)), length(dFdy(faceUV)));
    detail = 1. - smoothstep(0.019, 0.085, pixel);
    // The mesh has flat portrait normals. Give the temples and jaw a
    // gradual turn under the actual key, in the skinned head's frame.
    vec3 faceX = feyTangent(normal, eyeSpace, faceUV.x, faceDirection);
    vec3 faceY = feyTangent(normal, eyeSpace, faceUV.y, faceDirection);
    float front = smoothstep(0.09, 0.22, vPaper.z);
    vec2 faceTurn = clamp((faceUV - vec2(0.5,0.56)) * vec2(2.38, 1.85), -0.79, 0.79);
    // Turn in at the sockets, back out at the cheeks, then under the
    // jaw. Fade the smaller planes when the whole nose covers a pixel.
    float side = abs(cheek.x);
    float orbit = length((vec2(side, faceUV.y) - vec2(0.17,0.519)) / vec2(0.162,0.094));
    float bone = length((vec2(side, faceUV.y) - vec2(0.181,0.637)) / vec2(0.173,0.094));
    faceTurn.y += 0.33 * (1. - smoothstep(0.37,1.13,orbit))
                - 0.24 * (1. - smoothstep(0.16,1.14,bone)) + 0.40 * smoothstep(0.81,0.93,faceUV.y);
    vec2 nose = vec2(cheek.x / 0.064, (faceUV.y - 0.69) / 0.105);
    vec2 bridge = vec2(nose.x, max(0., nose.y) * 1.45);
    faceTurn += detail * bridge * (1. - smoothstep(0.29,1.19,length(nose)));
    normal = normalize(normal + front * (faceTurn.x * faceX + faceTurn.y * faceY));
  #elif defined(CHARCOAL_HAIR)
    // A broad wash spans adjacent strips. Drag a second load from root to
    // tip in each lock's own UV, so the short marks follow the animation.
    vec3 q = vProjection;
    vec2 pull = vPaper.yx * vec2(0.61, 0.96) + vec2(0.18,0.085) * q.xz;
    vec2 lock = vec2(q.y, q.x + 0.38 * q.z + 0.07 * sin(7. * q.y + 5. * q.x));
    vec4 block = feyMark(lock * vec2(0.44, 0.63));
    dab = 0.72 * block + 0.62 * feyMark(pull + 0.039 * block.ba);
    across = pull.y;
    detail = 1. - smoothstep(0.032, 0.17, fwidth(across));
  #elif defined(SOAR_SHAWL) && defined(USE_MAP)
    // The front fold has two copies of the same vertices at U=0 and
    // U=1. Give the wash one turn and the fine marks two, with a
    // periodic bend. Keep U unwrapped for the tangent and mip gradients.
    vec2 pull = vec2(0.434 * vMapUv.y, vMapUv.x);
    pull.y += 0.048 * sin(4.4 * pull.x + PI2 * pull.y);
    vec4 block = feyMark(pull + vec2(0.23, 0.41));
    dab = block + 0.58 * feyMark(pull * vec2(2.51, 2.) + 0.047 * block.ba);
    across = pull.y;
    detail = 1. - smoothstep(0.021, 0.11, fwidth(across));
  #else
    // Bind-space projection across three planes. Follow the body down a
    // limb, turn across the sash and follow the forearms in their T-pose.
    vec3 q = vPaper;
    float arm = smoothstep(0.29, 0.58, abs(q.x)) * smoothstep(2.88, 3.14, q.y);
    float horizontal = max(acrossWeave, arm);
    vec3 w = vProjection * vProjection;
    w *= w;
    w /= max(0.0001, w.x + w.y + w.z);
    vec2 a = mix(q.yz, vec2(q.z, -q.y), horizontal);
    vec2 b = mix(q.yx, vec2(q.x, -q.y), horizontal);
    vec2 c = mix(q.zx, vec2(q.x, -q.z), horizontal);
    vec2 pitch = vec2(0.43, 0.62);
    dab = w.x * feyMark(pitch * a + 0.32) + w.y * feyMark(pitch * c + 0.76)
        + w.z * feyMark(pitch * b + 0.14);
    across = mix(q.x + 0.43 * q.z, -q.y, horizontal);
    detail = 1. - smoothstep(0.035, 0.21, length(fwidth(q)));
  #endif
  // Read the nap before thinning the paint at front-facing angles.
  // Keep skin matte even in the rain.
  float polish = wet * detail * (0.39 * dab.a + 0.15 * dab.r);
  float roughness = mappedRoughness(feyRoughness, (1. - 0.88 * skin) * (polish + 0.07 * surfaceWetness));
  #if !defined(SOAR_PORTRAIT)
    // Leave broad cloth and hair planes to the light. Keep the loaded
    // tip on the turn of a fold and where a lock meets the sky.
    float facingEye = abs(dot(normal, normalize(vViewPosition)));
    dab *= 1. - 0.84 * smoothstep(0.21, 0.73, facingEye);
  #endif
  // Save the brush pressure before thinning the colour on skin. The edge
  // of each dry stroke still cuts a clear shape out of the reflected light.
  float bristle = wet * detail * (dab.a + 0.53 * dab.r - 0.23 * dab.b);
  #if defined(SOAR_PORTRAIT) && defined(USE_MAP)
    // On the face most of the brush follows the turning cheek and
    // the planes of the jaw. Leave the broad forehead nearly still.
    dab *= 0.27 + 0.57 * smoothstep(0.46,0.69,faceUV.y);
  #endif
  dab *= wet;
  vec3 tangent = feyTangent(normal, eyeSpace, across, faceDirection);
  float pigmentWeight = 1. - 0.84 * skin;
  float ridge = detail * pigmentWeight * (0.47 * dab.b + 0.31 * dab.a);
  normal = normalize(normal + ridge * tangent);
  vec3 swatch = vec3(1.12 * dab.r) + vec3(0.97, 0.10, -0.81) * dab.g;
  diffuseColor.rgb *= max(vec3(0.47), 1. + swatch * pigmentWeight);
  #if defined(SOAR_PORTRAIT) && defined(USE_MAP)
    // A thin rose glaze around the sockets, kept off the drawn line.
    vec2 eye = faceUV - vec2(faceUV.x < 0.5 ? 0.328 : 0.667, 0.55);
    float eyeWash = 1. - smoothstep(0.69, 1.13, length((eye + vec2(0., 0.03)) / vec2(0.16,0.075)));
    float blush = 1. - smoothstep(0.23, 1., length((eye - vec2(0.,0.11)) / vec2(0.19,0.095)));
    diffuseColor.rgb *= vec3(0.97, 1.045, 1.085) + wet * front *
      (vec3(-0.12, -0.13, -0.11) * eyeWash + vec3(0.12, -0.025, -0.04) * blush);
  #endif
`;

const finish = /* glsl */ `
  // Keep the sun and probe separate all the way through the half-tone.
  // The brush breaks the edge between colours without replacing shadows.
  float facing = clamp(abs(dot(broadNormal, geometryViewDir)), 0., 1.);
  float up = dot(normal, viewMatrix[1].xyz);
  vec3 base = diffuseColor.rgb;
  vec3 skyPaint = reflectedLight.indirectDiffuse;
  vec3 directPaint = reflectedLight.directDiffuse;
  float key = 0.5;
  vec3 incident = vec3(0.);
  #if NUM_DIR_LIGHTS > 0
    vec3 l = directionalLights[0].direction;
    float nl = dot(normal, l);
    #if defined(SOAR_CAST_RECEIVER) && !defined(CHARCOAL_HAIR)
      // The same animated tile that casts onto the roof also shades
      // the face, neck and folds. Use a much shorter bias for overlaps
      // between locks and skin. Leave the thin strips themselves alone.
      float local = smoothstep(0.10,0.48,nl) * (1. - smoothstep(7.,18.,vViewPosition.z));
      if (playerOn > 0.5 && local > 0. && soarCast < opacityCast) {
        vec3 sc = (playerViewProj * vec4(castPoint,1.)).xyz * 0.5 + 0.5;
        if (all(greaterThan(sc, vec3(0.))) && all(lessThan(sc, vec3(1.)))) {
          // Integrate a 1:2:1 tent with four linear depth comparisons.
          // The paired weights keep the penumbra continuous across texels.
          float size = float(textureSize(tPlayer,0).x);
          vec2 centre = clamp(sc.xy * (0.5 * size), 1.5, 0.5 * size - 1.5);
          vec2 f = fract(centre - 0.5);
          vec2 a = 3. - 2. * f, b = 1. + 2. * f;
          vec2 lo = (centre - f - (1. - f) / a) / size;
          vec2 hi = (centre - f + 1. + f / b) / size;
          float d = sc.z - playerBias * (0.26 + 0.46 * (1. - smoothstep(0.18,0.78,nl)));
          float lit = a.y * (a.x * texture(tPlayer, vec3(lo,d)) + b.x * texture(tPlayer,vec3(hi.x,lo.y,d)))
                    + b.y * (a.x * texture(tPlayer, vec3(lo.x,hi.y,d)) + b.x * texture(tPlayer,vec3(hi,d)));
          float shade = 0.76 * local * (1. - lit / 16.);
          float extraCast = (opacityCast - soarCast) * shade;
          directPaint *= 1. - extraCast / max(1.e-5, 1. - soarCast);
          soarCast += extraCast;
        }
      }
    #endif
    key = min(nl, nl * (1. - soarCast));
    incident = directionalLights[0].color * (1. - soarCast);
  #endif
  float pressure = (dab.r + 0.31 * dab.b) * (0.46 - 0.23 * skin);
  float feather = clamp(0.065 + 0.55 * fwidth(key), 0.065, 0.29);
  // Carry the shadow around a fold, across adjacent locks and down
  // the limbs. The cloth closes on itself at U=0 and U=1.
  vec2 dragged = vec2(0.);
  #ifndef SOAR_PORTRAIT
    vec3 layer = vPaper;
    #if defined(SOAR_SHAWL) && defined(USE_MAP)
      float wrap = PI2 * vMapUv.x;
      layer = vec3(cos(wrap), 2.8 * vMapUv.y, sin(wrap));
    #elif defined(CHARCOAL_HAIR)
      layer = vProjection;
    #endif
    dragged = shadowStroke(tFeyPaint, layer, broadNormal * mat3(viewMatrix), wetSun);
    dragged *= wet * (1. - skin);
  #endif
  float turn = key + pressure + 0.51 * dragged.r;
  float lightSide = smoothstep(0.24 - feather, 0.29 + feather, turn);
  float deep = 1. - smoothstep(-0.34 - feather, -0.06 + feather, turn);
  vec3 shade = mix(vec3(0.58,0.56,0.66), vec3(0.38,0.37,0.51), deep);
  shade *= 1. + 0.34 * dragged.r + vec3(0.26, 0.04, -0.20) * dragged.g;
  vec3 tone = mix(shade, vec3(1.10,1.04,0.96), lightSide);
  tone = mix(tone, vec3(1.01, 0.99, 0.98), 0.36 * skin);
  vec3 fill = skyPaint;
  #ifdef USE_LIGHT_PROBES
    vec3 zenith = max(vec3(0.), shGetIrradianceAt(vec3(0.,1.,0.), lightProbe));
    #ifdef SOAR_SKY_ACCESS
      zenith *= skyAccess;
    #endif
    #if NUM_DIR_LIGHTS > 0
      // Keep the cool sky wash on a shadowed face independent of
      // the direct lamp. Only lift the part that actually sees it.
      float skyFloor = 1. + 0.63 * smoothstep(0., 0.29, wetSun.y);
      float sunFill = sqrt(1. + luminance(directionalLights[0].color) / max(luminance(zenith), 1.e-6));
      zenith *= mix(skyFloor, max(skyFloor, sunFill), smoothstep(0., 0.48, key));
    #endif
    fill = base * zenith * RECIPROCAL_PI;
  #endif
  float bounce = (0.31 + 0.12 * deep) * (1.05 - 0.5 * up) * (1. - lightSide);
  vec3 under = 0.78 * (directPaint + (1.22 + bounce) * skyPaint) * tone;
  under += 0.38 * max(1.5 * shade * fill - under, vec3(0.));
  // Let the marks run into the lit side of a fold and fade into its trough.
  float dry = smoothstep(-0.089, 0.14, dab.a + 0.55 * dab.r);
  float sweep = wet * (0.28 + 0.72 * dry);
  float onSkin = smoothstep(0.5, 0.72, skin);
  // Compress the lit planes of the skin before adding the brush marks.
  // None of the cloth or metallic reflection is carried into these planes.
  under *= 1. - onSkin * (0.045 + 0.135 * lightSide);
  #ifdef SOAR_SHAWL
    // A single skylight plane travels along the upward fold. Its
    // shadow shares the colour of the sky falling on the hair.
    float fold = 0.58 * up + 0.42 * key + 0.27 * dab.r + 0.19 * dab.a;
    float roll = smoothstep(0.16, 0.46, fold);
    float skyFold = smoothstep(0.02, 0.51, up + 0.27 * dab.r);
    vec3 colour = mix(vec3(1.06, 1.01, 0.95), vec3(1.23, 1.26, 1.10), roll);
    under *= mix(vec3(1.), colour, wet);
    under += wet * (roll + 0.51 * skyFold) * (0.07 + 0.31 * dry) * skyPaint;
  #endif
  float skinLight = onSkin;
  #if defined(SOAR_PORTRAIT) && defined(USE_MAP)
    // Soften the centre of the face. Preserve the painted features and
    // use reflected skylight, attenuated with distance, for the eyes.
    float iris = 1. - smoothstep(0.028, 0.038 + 0.002 * dab.g, length(eye));
    float glint = 1. - smoothstep(0.001, 0.011 + 0.54 * pixel, length(eye + vec2(0.011,0.012)));
    vec3 reflection = vec3(0.);
    #ifdef USE_LIGHT_PROBES
      reflection = zenith * RECIPROCAL_PI;
    #endif
    under += wet * front * detail * iris * reflection *
      (0.65 * glint + vec3(0.19, 0.076, 0.026) * smoothstep(0.004,0.031,eye.y));
    // The swept edge beneath her fringe and the small reflected planes
    // beneath the mouth and along the near cheek share the sky colour.
    float fringe = 1. - smoothstep(0.21, 0.315,
      faceUV.y - 0.56 * abs(cheek.x) + 0.17 * cheek.x + 0.15 * dab.b);
    float mouth = 1. - smoothstep(0.32, 1., length(vec2(cheek.x, faceUV.y - 0.819
       + 0.74 * cheek.x * cheek.x) / vec2(0.101,0.028)));
    float fleck = 1. - smoothstep(0.3, 1., length((eye - vec2(0.,0.067 + 0.11 * dab.b))
       / vec2(0.103,0.033)));
    // Keep a wide band of warm light and a lilac shadow. Bend the
    // junction around the cheekbones and break it with the same marks.
    float planes = key + 0.16 * dab.r + 0.035 * dab.b;
    float bank = 1. - smoothstep(0.39 - feather, 0.63 + feather, planes);
    float edge = 1. - smoothstep(0.04,0.27,abs(planes - 0.51));
    vec3 glaze = mix(vec3(1.12,1.26,1.19), vec3(0.73,0.80,0.98), bank);
    glaze += edge * vec3(0.095,0.032,0.026);
    under = mix(under, under * glaze + (0.078 + 0.085 * deep) * skyPaint, wet * front);
    // Sweep a plane of diffuse light from the cheek towards the
    // temple. A shorter turn across the brow shares the same key.
    // Keep the reflected sky on the cheek away from the drawn eye.
    float sweepY = pull.y + 0.082 * dab.b - 0.18 * side;
    float cheekPlane = smoothstep(-0.15, -0.066, sweepY) * (1. - smoothstep(-0.008, 0.061, sweepY));
    cheekPlane *= smoothstep(0.038, 0.143, side) * (1. - eyeWash);
    float brow = (1. - smoothstep(0.28, 0.46, faceUV.y + 0.22 * dab.r)) * (1. - fringe);
    float brushLoad = wet * front * detail;
    float glow = smoothstep(0.092, 0.52, planes + 0.094 * dab.b) * (cheekPlane + 0.47 * brow);
    vec3 stain = mix(vec3(0.92, 0.94, 1.055), vec3(1., 1.12, 1.09), 1. - bank);
    under *= 1. + brushLoad * (stain - 1. + glow * vec3(0.07, 0.21, 0.19));
    under += brushLoad * glow * (fill * vec3(0.18, 0.24, 0.14)
      + directPaint * vec3(0.021, 0.067, 0.043));
    float eyeEdge = max(0.003, 0.5 * pixel);
    float rimEye = 1. - smoothstep(0.002, 0.003 + eyeEdge, abs(length(eye) - 0.035));
    under *= 1. - 0.21 * wet * front * rimEye * detail;
    under *= 1. + wet * front * (vec3(-0.29,-0.28,-0.13) * fringe +
      vec3(0.067,-0.17,-0.11) * mouth + vec3(0.055,0.083,0.062) * fleck * lightSide);
    // Leave the eyes, mouth and the drawn bridge of the nose untouched.
    skinLight *= mix(1., (1. - eyeWash) * (1. - mouth) *
       (0.29 + 0.71 * smoothstep(0.025, 0.14, side)), front);
  #endif
  #if NUM_DIR_LIGHTS > 0
    float strength = surfaceSpecularity * (1. + 0.42 * surfaceWetness);
    #if defined(SOAR_FIBRES) && (defined(CHARCOAL_HAIR) || defined(SOAR_SHAWL))
      // Pull the highlight along the fibre, with one shared visibility
      // and a rough lobe broad enough to survive the chase camera.
      float gloss = paintedHighlight(normal, geometryViewDir, l, roughness) * smoothstep(-0.11,0.36,nl);
      vec2 fibre = fibreResponse(normal, geometryViewDir, l, roughness);
      vec3 dye = mix(vec3(1.), sqrt(max(base,0.)),0.56);
      float grazing = (1. - facing) * (1. - facing);
      float gleam = (fibre.x * 0.36 + gloss * sweep * (0.022 + 0.012 * hair)) * strength;
      float scatter = (0.074 + 0.096 * hair) * grazing * fibre.y;
      // Low sunlight through a lock or fabric edge picks up the warm
      // beam. Weight the broad form so individual ridges don't sparkle.
      float backlight = smoothstep(0.25,0.88,-dot(geometryViewDir,l));
      float shoulder = smoothstep(-0.32,0.42,dot(broadNormal,l)) * (1. - facing);
      scatter += (0.055 + 0.089 * hair) * backlight * shoulder * (0.74 + 0.34 * sweep);
      under += dye * incident * (gleam + scatter) * (0.66 + 0.52 * hair);
    #else
      // Diffuse the reflection across the whole lit plane of the skin.
      // Use the smooth form, then tint its shoulder with the brush. Keep
      // the narrower bristle highlights on the costume and jewellery.
      vec3 h = l + geometryViewDir;
      h *= inversesqrt(max(dot(h,h), 1.e-6));
      float soft = smoothstep(1. - 0.84 * roughness, 1., dot(h, broadNormal) + 0.09 * dab.r);
      soft *= smoothstep(0., 0.78, dot(broadNormal, l));
      float wash = clamp(0.47 + 0.62 * dab.r + 0.34 * dab.g, 0.22, 0.72);
      float gloss = 0.008 * skinLight * soft * wash * surfaceSpecularity;
      float load = smoothstep(0.027,0.155,bristle);
      float width = roughness * roughness;
      float shine = smoothstep(1. - 0.64 * width, 1. - 0.14 * width, dot(h, normal) + 0.26 * bristle)
                  * smoothstep(0.14,0.67,nl) * (0.36 / width);
      float stroke = mix(0.23, 0.025 + 0.975 * load, wet * detail);
      vec3 pigment = mix(sqrt(max(base, 0.)), vec3(1.,0.75,0.56), 0.36);
      vec3 spec = incident * pigment * mix(0.009 * strength * shine * stroke, gloss, onSkin);
      under += min(spec, mix(0.12, 0.038, onSkin) * under);
    #endif
  #endif
  #ifdef CHARCOAL_HAIR
    // A broken curve of silver ties neighbouring locks into one shape.
    float arc = vProjection.y + 0.13 * vProjection.x - 4.055 + 0.12 * dab.b;
    float ribbon = 1. - smoothstep(0.023, 0.107, abs(arc));
    under *= 1. + wet * (ribbon * (0.08 + 0.40 * dry) - 0.16);
    under *= mix(vec3(0.98,1.05,1.18), vec3(1.), lightSide);
    // Reserve the ivory for the part of a lock facing the key.
    float ivory = smoothstep(0.26, 0.68, key + 0.17 * up + 0.19 * bristle);
    under *= mix(vec3(1.), mix(vec3(0.68, 0.76, 0.99), vec3(1.09, 1.15, 1.02), ivory), wet);
  #endif
  // Leave the contour to the actor mask. Grazing normals also occur
  // on folds and locks well inside the silhouette.
  outgoingLight = max(under, vec3(0.)) + totalEmissiveRadiance;
  #include <opaque_fragment>
`;

export function paintFey(material: THREE.MeshLambertMaterial, name: string) {
  if (material.defines?.SOAR_FIGURE !== undefined) return;
  material.stencilRef = FIGURE_STENCIL;
  material.defines = { ...material.defines, SOAR_FIGURE: '' };
  if (name === 'portrait') material.defines.SOAR_PORTRAIT = '';
  if (name === 'shawl') {
    material.defines.SOAR_SHAWL = '';
    // Filter the woven border across the same join. The neck and hem
    // are separate edges, so leave the vertical wrap clamped.
    if (material.map && material.map.wrapS !== THREE.RepeatWrapping) {
      material.map.wrapS = THREE.RepeatWrapping;
      material.map.needsUpdate = true;
    }
  }
  const prepare = material.onBeforeCompile;
  material.onBeforeCompile = function (shader, renderer) {
    prepare.call(this, shader, renderer);
    shader.uniforms.tFeyPaint = { value: pigment() };
    shader.uniforms.feyRoughness = { value: dryRoughness[name] ?? 0.72 };
    shader.uniforms.acrossWeave = { value: /^(sash|cord|wraps|armbands)$/.test(name) ? 1 : 0 };
    shader.fragmentShader = declarations + shader.fragmentShader
      .replace('#include <map_fragment>', ground)
      .replace('#include <normal_fragment_begin>', brush)
      .replace('#include <opaque_fragment>', finish);
  };
  material.needsUpdate = true;
}
