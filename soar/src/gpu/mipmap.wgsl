@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var linear: sampler;
@vertex fn fullscreen(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
  return vec4f(f32(id & 1u)*4-1, f32(id & 2u)*2-1, 0, 1);
}
@fragment fn mip(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = max(textureDimensions(image)/2u,vec2u(1));
  return textureSample(image,linear,p.xy/vec2f(size));
}
