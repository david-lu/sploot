// One independently updated sample for each school. There is at most one
// entry per route and frame, regardless of the number of visible fish.
@group(1) @binding(0) var<storage, read> centres: array<f32>;
@group(1) @binding(1) var<storage, read> requests: array<f32>;
@group(1) @binding(2) var<storage, read_write> routeLight: array<vec2f>;
@compute @workgroup_size(64)
fn lightSchools(@builtin(global_invocation_id) id: vec3u) {
  if id.x>=u32(f.school.y) { return; }
  let at = 3u*id.x;
  let p = vec3f(centres[at],centres[at+1],centres[at+2]);
  let index = u32(requests[at]+f.school.x*requests[at+1]);
  var visibility = 1.;
  if f.casters.x>0. { visibility = min(playerLight(p),soldierLight(p)); }
  if f.sun.w>0. {
    let c = depthCoord(p,0);
    let reach = cityReach(c,0,false);
    if reach>0. && c.z>0. && c.z<1. {
      let v = textureSampleCompareLevel(city,compare,c.xy,0,c.z+f.shadows.z);
      visibility = min(visibility,mix(1.,v,reach));
    }
  }
  let cloud = 1.-sunlight(p+f.cloudRay.xyz*2.,18);
  let response = max(f.school.z,requests[at+2]);
  routeLight[index] = mix(routeLight[index],vec2f(1.-visibility,cloud),response);
}
