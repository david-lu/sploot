import { CLOUD_SUN_GLSL } from './cloudLight';
import { STROKE_ROWS } from '../../soar/src/brushstroke';

// Shared by Lambert scenery, concrete, characters and vegetation. The
// material still has the diffuse, specular and emissive terms available
// separately when these visibility functions are evaluated.
export const SURFACE_LIGHT_GLSL = /* glsl */ `
  #define SOAR_SKY_ACCESS
  ${CLOUD_SUN_GLSL}
  uniform vec3 beamDirection;
  float sunTransmission(vec3 p) {
    return cloudSun(p, beamDirection, 0.7).y;
  }
  float skyTransmissionAt(vec3 p) {
    return cloudSky(p, beamDirection.y);
  }
  #if defined(CHARCOAL_PLAYER) || defined(GARDEN_SURFACE)
    #define SOAR_FIBRES
    // Thin surfaces scatter light through the back as well as
    // reflecting it. Return a rough sheen and a forward lobe in
    // inverse steradians. The caller supplies the fibre colour.
    vec2 fibreResponse(vec3 n, vec3 v, vec3 l) {
      vec3 h = v + l;
      float nh = dot(n, h) * inversesqrt(max(0.0001, dot(h, h)));
      float nl = max(0., dot(n, l));
      float nv = clamp(abs(dot(n, v)), 0., 1.);
      // Charlie distribution with inverse roughness 2.
      float d = 0.63662 * max(0., 1. - nh * nh);
      // The normal-incidence reflectance is low for dyed cloth. Keep
      // the underlying pigment visible in front light.
      float hv = clamp(0.5 * length(h), 0., 1.);
      float fresnel = 0.045 + 0.955 * pow(1. - hv, 5.);
      float sheen = fresnel * d * nl / max(0.01, 4. * (nl + nv - nl * nv));
      float f = max(0.16, 1.36 + 1.20 * dot(v, l));
      float through = 0.05093 / (f * sqrt(f));
      #ifdef CHARCOAL_HAIR
        // Foreshortened locks project into the same small patch of
        // silver. Group their sharpest reflections and let the broader
        // painted edge carry the light when looking towards the sun.
        float footprint = max(length(dFdx(vPaper.xy)), length(dFdy(vPaper.xy)));
        float fine = smoothstep(0.01, 0.073, footprint);
        float overlap = min(1., 1.35 * brushwork) * smoothstep(0.41, 0.85, -dot(v, l));
        float veil = overlap * (0.38 + 0.52 * fine);
        through *= 1. - veil;
        sheen *= 1. - 0.7 * veil;
      #endif
      #ifdef GARDEN_SURFACE
        // Read along each bent petal. Its brush row travels with the
        // flower and its projected width sets the smallest useful mark.
        float pressure = min(1., 1.38 * brushwork) * smoothstep(2.5, 10., vRoot.z);
        bool blade = vStroke.z < 1.5;
        bool petal = vStroke.z > 2.5 && vStroke.z < 5.5;
        if (pressure > 0. && (blade || petal)) {
          float t = clamp(vStroke.x, 0., 1.);
          float side = clamp(vStroke.y, -1., 1.);
          float lod = max(0., log2(64. / vRoot.z));
          vec2 uv = vec2(t, (vStroke.w + 0.5 + 0.5 * side) / ${STROKE_ROWS}.);
          vec2 bristle = textureLod(leafStroke, uv, lod).rg;
          float edge = 1. - bristle.r;
          // The centre holds the local pigment. Thin, frayed tips pick
          // up a narrow wash of the sun's own colour. Both go through
          // the existing direct-light shadow test in the garden shader.
          float tip = smoothstep(0.54, 0.98, t + 0.24 * edge);
          float veil = 0.56 * edge + 0.44 * tip;
          float back = max(0., -dot(v, l));
          if (petal) {
            through *= 1. + pressure * (0.77 * veil - 0.38);
            sheen += pressure * veil * tip * (0.13 * nl + 0.25 * back * back);
          }
          // Fold a broad stroke of sunlight over one side of the midrib.
          // vStroke is carried through the wind deformation. Let the
          // reflection follow the light as the strip turns towards it.
          float along = dot(n, l);
          float cheek = side + 0.37 * (bristle.g - 0.5) + 0.14 * (t - 0.5);
          float fold = smoothstep(-0.43, 0.31, cheek + 0.25 * along);
          float glint = smoothstep(0.28, 0.80, t + 0.18 * edge) * fold;
          float wet = keyShape * pressure;
          through *= 1. + wet * (glint * 1.36 - 0.42);
          sheen += wet * glint * (0.11 + 0.23 * back) * (0.32 + 0.68 * nl);
        }
      #endif
      return vec2(sheen, through);
    }
  #endif
`;
