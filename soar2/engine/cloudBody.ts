import { CLOUD_BOUNDARY_GLSL } from '../../soar/src/cloudvol';

// Operate on the low-resolution bank before the city, atmosphere or
// stroke atlas. Soar's colourBoundary uses square-root radiance on both
// sides, tests depth at equal opacity and limits pickup near a hot glint.
export const cloudBody = /* glsl */ `
  ${CLOUD_BOUNDARY_GLSL}
  uniform sampler2D tFront;
  uniform float skyBrushwork, textureStrength;
  layout(location=1) out vec4 depths;
  layout(location=2) out vec4 foreground;

  void main() {
    ivec2 cell = ivec2(gl_FragCoord.xy);
    vec4 raw = texelFetch(tCur, cell, 0);
    vec4 bank = texelFetch(tCurDist, cell, 0);
    foreground = texelFetch(tFront, cell, 0);
    gl_FragColor = raw;
    depths = bank;
    // Leave translucent rims to the outer brush. The sign comes from
    // the broad shape field, so the join follows the cloud in a pan.
    float pressure = min(1., skyBrushwork * 1.5) * min(1., textureStrength);
    if (bank.a < 0.5 || pressure <= 0.) return;
    float pull = clamp(foreground.z / bank.a, -1., 1.);
    float strength = pressure * smoothstep(0.50, 0.94, bank.a) * abs(pull);
    if (strength < 0.01) return;
    float reach = clamp(float(textureSize(tCur, 0).y) / 146., 1.35, 3.8);
    vec4 delta;
    float edge = colourBoundary(raw.rgb, bank, pull, reach * colourReach(bank), 0., delta);
    if (edge <= 0.) return;
    // Carry the shadow fraction with its colour. Opacity and both depth
    // moments stay unchanged, including where a tower splits two banks.
    vec3 root = sqrt(raw.rgb / bank.a) + 0.72 * strength * delta.rgb;
    gl_FragColor.rgb = root * root * bank.a;
    depths.z = clamp(bank.z + 0.72 * strength * delta.a * bank.a, 0., bank.a);
  }
`;
