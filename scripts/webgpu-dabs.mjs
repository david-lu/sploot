// Keep count, spacing, sensor response, jitter and the random seed in sync
// with the original stroke shader. The mask retains each original copy ID,
// including holes left by count jitter. Never renumber surviving tips.
export function dabPlan(vertex) {
  const section = (a, b) => vertex.slice(vertex.indexOf(a), vertex.indexOf(b, vertex.indexOf(a)));
  const count = section('    int count = int(dab.y);', '    if (copyIndex >= count * steps)');
  const amount = section('      float amount = response(inputs.z', '      if (copyIndex % count');
  const functions = section('uint hash(uint x)', '#ifdef S_DABS');
  return `
uniform usampler2D uStroke1;
uniform int uDrawCount;
uniform bool uReverse;
uniform bool uUseDabs;
uniform vec4 uHead[9], uDab[9], uPose[9], uDabControl[9];
${functions}
${section('float response(float control', 'float random01(')}
${vertex.match(/float random01\(uint h[^]*?\n}/)[0]}
uint maskFor(uint aIndex) {
  ivec2 tc = ivec2(int(aIndex & 1023u),int(aIndex >> 10));
  uvec4 b = texelFetch(uStroke1,tc,0);
  vec2 size = unpackHalf2x16(b.z);
  if (!(size.y > 0.0)) return 0u;
  int style = int((b.y >> 24) & 15u);
  if (!uUseDabs || style == 3) return 1u;
  int brushSlot = int(b.y >> 28);
  vec4 dab = uDab[brushSlot], head = uHead[brushSlot];
  vec4 pose = uPose[brushSlot], inputs = uDabControl[brushSlot];
  float pressure = pose.x >= 0.0 ? pose.x : unpack8(b.x).a;
  vec3 sensors = vec3(pose.yz, inputs.w);
  uint h = hash(aIndex ^ hash(10u * 0x9e3779b9u + 0x85ebca6bu)) & 0xffffffu;
${count}
  if (count == 1) return (1u << uint(steps)) - 1u;
  uint mask = 0u;
  for (int stepIndex = 0; stepIndex < steps; ++stepIndex) {
${amount}
    int tips = min(count, max(1, int(round(dab.y * amount))));
    mask |= ((1u << uint(tips)) - 1u) << uint(stepIndex * count);
  }
  return mask;
}
shared uint partial[256];
layout(local_size_x=256) in;
void main() {
  uint j = gl_GlobalInvocationID.x;
  uint lane = gl_LocalInvocationIndex;
  uint mask = 0u;
  if (j < visibleCount) {
    uint slot = uReverse ? uint(uDrawCount) - 1u - j : j;
    mask = maskFor(order[slot].x);
  }
  uint n = uint(bitCount(mask));
  uint sum = n;
  partial[lane] = n;
  for (uint s=1u; s<256u; s*=2u) {
    barrier();
    if (lane >= s) sum += partial[lane-s];
    barrier();
    partial[lane] = sum;
  }
  if (j < visibleCount) plans[j] = uvec2(sum-n, mask);
  if (lane == 255u) offsets[gl_WorkGroupID.x] = sum;
}`;
}

export function dabVertex(src) {
  const a = src.indexOf('  int quad = gl_InstanceID');
  const b = src.indexOf('  ivec2 tc =', a);
  const original = src.slice(a, b);
  const corner = original.match(/  vec2 aCorner = [^;]+;/)[0];
  // Negative range starts encode ~firstDab. The regular range is still
  // valid when there is only one copy or an unusually dense run overflows.
  return src.slice(0, a) + `  int quad = gl_InstanceID * 128 + (gl_VertexID >> 2);
  int copyIndex;
  uint aIndex;
  bool scheduled = uFirst < 0;
  if (scheduled) {
    int j = (~uFirst) + quad;
    if (j >= uLast) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    uint token = dabIDs[j];
    aIndex = token >> 4u;
    copyIndex = int(token & 15u);
  } else {
    copyIndex = quad % uCopies;
    int k = uFirst + quad / uCopies;
    if (k >= uLast) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    int slot = uReverse ? uDrawCount - 1 - k : k;
    uvec2 entry = texelFetch(uOrder, ivec2(slot & 4095, slot >> 12), 0).rg;
    if (entry.g == 0xffffffffu) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
    aIndex = entry.r;
  }
${corner}
` + src.slice(b)
    .replace('if (copyIndex >= count * steps)', 'if (!scheduled && copyIndex >= count * steps)')
    .replace('if (count > 1)', 'if (!scheduled && count > 1)');
}
