import { CLOUD_SUN_GLSL } from './cloudLight';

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
      return vec2(sheen, 0.05093 / (f * sqrt(f)));
    }
  #endif
`;
